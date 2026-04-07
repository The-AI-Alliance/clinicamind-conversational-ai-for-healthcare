# AWS Deployment Guide

This guide documents the deployment of the conversational-infra voice agent to AWS EC2, including lessons learned and troubleshooting steps.

## Architecture Overview

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│     Twilio      │────▶│   EC2 Instance  │────▶│   External      │
│  SIP Trunking   │     │  (t3.medium)    │     │   Services      │
└─────────────────┘     └─────────────────┘     └─────────────────┘
                               │
                               ├── LiveKit Server (Docker)
                               ├── LiveKit SIP (Docker)
                               ├── Voice Agent (PM2)
                               ├── Redis (Docker)
                               └── MongoDB (Docker)
```

## EC2 Instance Requirements

### Instance Type

| Type | vCPUs | Memory | Status |
|------|-------|--------|--------|
| t3.small | 2 | 2 GB | ❌ Memory pressure, agent freezes |
| t3.medium | 2 | 4 GB | ✅ Recommended minimum |

**Lesson learned:** The voice agent with Krisp noise cancellation, Silero VAD, and multiple STT/TTS connections requires at least 4GB RAM. With 2GB, the instance froze under load.

### PM2 Configuration

Use PM2 with memory limits to prevent runaway memory usage:

```bash
pm2 start "pnpm agent:livekit:dev" --name livekit-agent --max-memory-restart 1G
```

## Security Group Configuration

### Twilio IP Ranges

Twilio SIP signaling comes from specific IP ranges. Lock down port 5060 to these CIDRs instead of 0.0.0.0/0:

**SIP Signaling (TCP/UDP 5060):**
- Ashburn: `54.172.60.0/30`
- Oregon: `54.244.51.0/30`
- Dublin: `54.171.127.192/30`
- Frankfurt: `35.156.191.128/30`
- Additional: `64.95.96.0/24`

**RTP Media (UDP 10000-60000):**
- `168.86.128.0/18`

### LiveKit WebRTC (Public)

These ports must be open to 0.0.0.0/0 for browser clients:
- TCP 7880 - LiveKit API
- TCP 7881 - LiveKit TCP fallback
- UDP 3478 - STUN
- TCP 5349 - TURN TLS
- UDP 30000-40000 - **TURN relay** (critical for Listen In)
- UDP 50000-60000 - WebRTC UDP

**Important:** The TURN relay range (UDP 30000-40000) is essential for browser clients behind NAT to connect via WebRTC. Without this, the "Listen In" feature will fail with "could not establish pc connection".

### Security Group Script

Use `scripts/create-security-group.sh` to create a properly configured security group:

```bash
./scripts/create-security-group.sh
```

Then attach it to the EC2 instance:
```bash
aws ec2 modify-instance-attribute --instance-id <INSTANCE_ID> --groups <SG_ID>
```

## Firewalld Configuration

**Critical:** Amazon Linux 2023 runs `firewalld` by default, which blocks traffic even if security groups allow it.

### Check if firewalld is blocking traffic

```bash
# Check if firewalld is running
sudo systemctl status firewalld

# Test port connectivity from outside
nc -vzu <EC2_IP> 5060  # UDP
nc -vz <EC2_IP> 5060   # TCP
```

### Open required ports

```bash
# SIP signaling
sudo firewall-cmd --permanent --add-port=5060/tcp
sudo firewall-cmd --permanent --add-port=5060/udp

# RTP media
sudo firewall-cmd --permanent --add-port=10000-60000/udp

# Apply changes
sudo firewall-cmd --reload

# Verify
sudo firewall-cmd --list-ports
```

## LiveKit Configuration

### External IP for WebRTC

LiveKit must advertise the EC2 public IP for ICE candidates. Add `use_external_ip: true` to `config/livekit.yaml`:

```yaml
rtc:
  port_range_start: 50000
  port_range_end: 60000
  tcp_port: 7881
  use_external_ip: true  # Critical for WebRTC from browsers

turn:
  enabled: false  # Use built-in TURN, not external TLS TURN
```

**Why:** Without `use_external_ip`, LiveKit advertises internal Docker IPs which browsers can't reach. This causes "could not establish pc connection" errors.

### Egress (Recording) Configuration

The egress container runs in host network mode, so it must use `localhost` instead of container names in `config/egress.yaml`:

```yaml
api_key: devkey
api_secret: secret-that-is-at-least-32-characters-long
ws_url: ws://localhost:7880  # NOT ws://livekit:7880

redis:
  address: localhost:6379  # NOT redis:6379

s3:
  endpoint: http://localhost:9000  # NOT http://minio:9000
  # ... other S3 config
```

**Why:** In host network mode, Docker container names don't resolve. The egress Chrome browser connects via WebRTC which requires reaching the actual ports.

### Recording Timing

Room composite egress uses Chrome which takes 5-15 seconds to initialize. The agent must not disconnect too quickly after call ends:

```typescript
// In livekit-agent.ts - delay before room disconnect
setTimeout(async () => {
  await ctx.room.disconnect();
}, 8000);  // 8 seconds, NOT 500ms
```

**Why:** If the room closes before Chrome finishes initializing, egress fails with "Start signal not received" (code 412).

## SIP Trunk Setup

### Configure LiveKit SIP

Run the setup script to create the SIP trunk and dispatch rules:

```bash
pnpm sip:setup
```

This creates:
- Inbound SIP trunk for your Twilio phone number
- Dispatch rule for agent routing (individual rooms per call)

### Twilio Origination URI

In Twilio Console > Elastic SIP Trunking > Trunks > Origination:

```
sip:<EC2_PUBLIC_IP>:5060;transport=udp
```

### Verify SIP Configuration

```bash
# Check SIP is listening
ss -tulnp | grep 5060

# Check LiveKit SIP logs
docker logs livekit-sip --tail 50

# Test from outside
nc -vzu <EC2_IP> 5060
```

## Agent Code Requirements

### Room Connection Order

The voice agent must connect to the room BEFORE starting the session:

```typescript
// ✅ Correct order
await ctx.connect();  // Connect to room first
await session.start({ agent, room: ctx.room });  // Then start session

// ❌ Wrong order (causes "Waiting for track subscription" timeout)
await session.start({ agent, room: ctx.room });
await ctx.connect();
```

**Why:** The session.start() sets up audio track subscriptions. If the room isn't connected, there are no participants to subscribe to, and the SIP server times out waiting.

### Non-blocking Observability

Weave/W&B tracing should not block the call connection path:

```typescript
// ✅ Fire and forget
callTracer.start().catch((err) => {
  logger.warn({ error: err }, 'Tracing failed - continuing without');
});

// ❌ Blocking (can hang if Weave has issues)
await callTracer.start();
```

## Troubleshooting

### Call rings but no answer

**Symptom:** Twilio shows call connected, phone rings, but no audio/answer.

**Check SIP logs:**
```bash
docker logs livekit-sip --tail 50 | grep -E "(Waiting|subscri|track)"
```

If you see "Waiting for track subscription(s)" followed by "cancelled", the agent isn't subscribing to tracks.

**Causes:**
1. Room connection order wrong (see above)
2. Agent hanging on initialization (check for blocking awaits)
3. Agent not receiving job requests (check LiveKit server logs)

### Connection timeout from Twilio

**Symptom:** Twilio Error 32011 - Request timeout

**Check:**
1. Security group allows Twilio IPs on port 5060
2. Firewalld is not blocking the port
3. SIP server is running: `docker ps | grep sip`
4. SIP server is listening: `ss -tulnp | grep 5060`

### Agent freezes/crashes

**Symptom:** Agent stops responding, PM2 shows high memory

**Solutions:**
1. Upgrade to t3.medium (4GB RAM)
2. Add PM2 memory limit: `--max-memory-restart 1G`
3. Check for memory leaks in logs

### Listen In not connecting (WebRTC failure)

**Symptom:** Dashboard shows "CONNECTING..." but never connects, or "could not establish pc connection"

**Check LiveKit logs:**
```bash
docker logs livekit --tail 50 | grep -E "(listener|filtered|without connection)"
```

If you see `[remote][filtered]` candidates or "removing participant without connection":

**Causes & Solutions:**
1. **Missing TURN relay ports** - Add UDP 30000-40000 to security group
2. **Missing external IP config** - Add `use_external_ip: true` to livekit.yaml
3. **Firewalld blocking** - Open ports in both `public` and `docker` zones

```bash
# Verify firewalld
sudo firewall-cmd --zone=public --list-ports
sudo firewall-cmd --zone=docker --list-ports

# Add TURN relay ports if missing
sudo firewall-cmd --permanent --add-port=30000-40000/udp
sudo firewall-cmd --zone=docker --permanent --add-port=30000-40000/udp
sudo firewall-cmd --reload
```

### Recording not saved (Egress failure)

**Symptom:** Call completes but no recording appears, egress logs show errors

**Check egress logs:**
```bash
docker logs livekit-egress --tail 50
```

**Common errors:**

1. **"Start signal not received" (code 412)**
   - Room closing too fast before Chrome initializes
   - Solution: Increase disconnect delay to 8+ seconds in agent code

2. **WebSocket connection failed**
   - Egress config using container names in host network mode
   - Solution: Change `ws://livekit:7880` to `ws://localhost:7880` in egress.yaml

3. **S3 upload failed**
   - MinIO not accessible
   - Solution: Change `http://minio:9000` to `http://localhost:9000` in egress.yaml

**Verify egress is recording:**
```bash
# Check for active egress
docker logs livekit-egress --since 1m | grep -E "(START_RECORDING|egress_active|egress_complete)"

# Check recordings in MinIO
docker exec minio mc ls local/recordings/ --recursive | tail -5
```

## Monitoring

### PM2 Logs

```bash
# Live logs
pm2 logs livekit-agent

# Last 100 lines
pm2 logs livekit-agent --lines 100 --nostream
```

### Docker Logs

```bash
# LiveKit server
docker logs livekit --tail 50

# SIP server
docker logs livekit-sip --tail 50

# Redis
docker logs redis --tail 50
```

### Health Check

```bash
# Check all services
docker ps
pm2 status

# Test SIP connectivity
nc -vzu <EC2_IP> 5060
```

## AWS CLI Multi-Account Setup

If your EC2 is in a different account than your default AWS profile:

```bash
# Add profile for dev account
aws configure --profile dev

# Use the profile
export AWS_PROFILE=dev

# Or specify per-command
aws ec2 describe-instances --profile dev
```

## SSL/TLS Certificates

For HTTPS setup with Let's Encrypt, see [SSL/TLS Certificates](./ssl-certificates.md).

## Internal vs Public URLs

**Critical**: The voice dashboard frontend (Amplify) is hosted externally and cannot access `localhost` on the EC2 instance. All URLs returned to browser clients must use the public nginx domain.

### URL Pattern

| Context | Use | Example |
|---------|-----|---------|
| Server-to-server | localhost | `ws://localhost:7880`, `http://localhost:9000` |
| Browser clients | nginx domain | `wss://convo-infra.dev.clinicamind.com/livekit/` |

### Environment Variables (voice-dashboard server)

```env
# Internal URLs (server-side operations)
LIVEKIT_URL=ws://localhost:7880
MONGODB_URL=mongodb://localhost:27017/clinicamind
REDIS_URL=redis://localhost:6379
S3_ENDPOINT=http://localhost:9000

# Public URLs (returned to browser clients via GraphQL)
LIVEKIT_PUBLIC_URL=wss://convo-infra.dev.clinicamind.com/livekit/
PUBLIC_URL=https://convo-infra.dev.clinicamind.com
```

### How It Works

1. **GraphQL API**: Browser calls `https://convo-infra.dev.clinicamind.com/graphql`
   - nginx proxies to `http://127.0.0.1:4000/graphql`

2. **Audio playback**: Browser requests `https://convo-infra.dev.clinicamind.com/audio/{roomName}`
   - nginx proxies to `http://127.0.0.1:4000/audio/{roomName}`
   - Server fetches from MinIO at `http://localhost:9000`

3. **Listen In (WebRTC)**:
   - Browser calls `getListenToken` mutation via GraphQL
   - Server returns `serverUrl: wss://convo-infra.dev.clinicamind.com/livekit/`
   - Browser connects WebSocket to nginx
   - nginx proxies to `ws://127.0.0.1:7880`
   - WebRTC media goes directly via TURN relay (UDP 30000-40000)

### Common Mistakes

**WRONG**: Returning localhost URLs to browser
```typescript
// This breaks - browser can't reach EC2's localhost
return { serverUrl: 'ws://localhost:7880' };
```

**WRONG**: Using direct IP (bypasses SSL, exposes ports)
```env
PUBLIC_URL=http://54.198.5.168:4000
```

**CORRECT**: Use nginx domain for all browser-facing URLs
```env
PUBLIC_URL=https://convo-infra.dev.clinicamind.com
LIVEKIT_PUBLIC_URL=wss://convo-infra.dev.clinicamind.com/livekit/
```

Quick reference for firewalld:

```bash
# Open ports for SSL/ACME
sudo firewall-cmd --add-port=80/tcp --permanent   # HTTP (ACME + redirect)
sudo firewall-cmd --add-port=443/tcp --permanent  # HTTPS
sudo firewall-cmd --zone=docker --add-port=80/tcp --permanent
sudo firewall-cmd --zone=docker --add-port=443/tcp --permanent
sudo firewall-cmd --reload
```

## Deployment Checklist

### Infrastructure
- [ ] EC2 instance is t3.medium or larger
- [ ] Security group has Twilio IP ranges for SIP (5060)
- [ ] Security group has WebRTC ports (7880, 7881, 50000-60000 UDP)
- [ ] Security group has TURN relay ports (30000-40000 UDP)
- [ ] Security group has HTTP (80) and HTTPS (443)
- [ ] Firewalld ports open in both `public` and `docker` zones

### LiveKit Configuration
- [ ] `use_external_ip: true` in livekit.yaml
- [ ] Egress config uses `localhost` (not container names)
- [ ] Agent disconnect delay is 8+ seconds for recording

### Services
- [ ] Docker containers running (livekit, livekit-sip, livekit-egress, redis, mongodb, minio)
- [ ] SIP trunk and dispatch rules configured
- [ ] Twilio origination URI points to EC2 IP
- [ ] Agent running via PM2 with memory limits
- [ ] SSL certificate issued and nginx configured

### Verification
- [ ] Test call connects and Luna speaks
- [ ] Listen In connects (WebRTC working)
- [ ] Recording saved to MinIO after call ends

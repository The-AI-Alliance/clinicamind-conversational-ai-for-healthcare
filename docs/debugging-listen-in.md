# Debugging the Listen-In Feature: A Case Study

This document captures the debugging journey and learnings from implementing real-time audio listen-in for the Voice Dashboard. It covers multiple interconnected issues that were discovered and resolved.

---

## Initial Symptoms

### Problem 1: Listen-In Audio Not Working
- Dashboard showed "CONNECTED" status
- Live transcript was updating correctly
- Audio element had `readyState: 0` (no data flowing)
- Console showed: `404 (Not Found)` on `/rtc/v1/validate`

### Problem 2: Call History Not Loading
- Error: `"Int cannot represent non-integer value: 76.475467306"`
- Recent calls were not displaying in history view

### Problem 3: Calls Not Connecting (Later Discovery)
- SIP bridge error: `"no room name"`
- Calls were being rejected with status 486

---

## Diagnostic Process

### Step 1: Analyze the Network Architecture

```
┌─────────────────────┐
│  Your Laptop        │
│  (localhost:3003)   │
│                     │
│  Dashboard ─────────┼──── WebSocket (TCP 7880) ───► Works ✓
│                     │
│                     ├──── WebRTC Media (UDP) ─────► Blocked ✗
└─────────────────────┘
            │
            ▼
┌─────────────────────┐
│  EC2 (54.198.5.168) │
│                     │
│  LiveKit Server     │
│  SIP Bridge         │
│  Agent              │
└─────────────────────┘
```

**Key Insight**: The dashboard connects to LiveKit via WebSocket (TCP 7880) which works through NAT. But WebRTC media uses UDP which requires either:
- Direct UDP connectivity (not possible through most NATs)
- TURN server to relay media

### Step 2: Check LiveKit Server Logs

```bash
ssh ec2-user@54.198.5.168 'docker logs livekit --tail 30'
```

Found:
- LiveKit version was **1.8.4** (outdated)
- TURN was **disabled**
- API secret was too short (security warning)

### Step 3: Check livekit-client Version Mismatch

Dashboard used `livekit-client: ^2.9.0` but server was `1.8.4`.

The 404 error on `/rtc/v1/validate` was caused by the newer client SDK trying to use an endpoint that didn't exist in the older server.

### Step 4: Check GraphQL Resolver

The `duration` field was stored as a float in MongoDB but GraphQL schema expected `Int`:

```typescript
// Before (broken)
duration: doc.duration,  // Could be 76.475467306

// After (fixed)
duration: Math.round(doc.duration || 0),  // Returns 76
```

### Step 5: Check SIP Dispatch Rule

```bash
pnpm tsx scripts/check-sip-config.ts
```

Found the dispatch rule was using `dispatchRuleDirect` with empty room name:

```json
{
  "rule": {
    "dispatchRuleDirect": {
      "roomName": "",  // ← Empty = calls fail!
      "pin": ""
    }
  }
}
```

---

## Root Causes Identified

| Issue | Root Cause | Impact |
|-------|------------|--------|
| Audio not flowing | TURN disabled + client behind NAT | WebRTC media can't traverse NAT |
| 404 on /rtc/v1/validate | LiveKit server v1.8.4 vs client v2.9.0 | Version mismatch |
| Duration error | Float stored, Int expected in GraphQL | Call history page crashes |
| Calls not connecting | Wrong SIP dispatch rule type | "no room name" error |
| Auth errors in logs | API secret < 32 characters | Security warnings |

---

## Solutions Applied

### 1. Update LiveKit Server to Latest

```yaml
# docker-compose.ec2.yml
services:
  livekit:
    image: livekit/livekit-server:latest  # Was v1.8
```

This brought the server from v1.8.4 to v1.9.11, compatible with livekit-client v2.9.0.

### 2. Enable TURN Server

```yaml
# config/livekit.ec2.yaml
turn:
  enabled: true
  domain: 54.198.5.168
  udp_port: 3478  # TURN signaling
  # Relay ports: 30000-40000 (auto-configured)
```

TURN allows external clients behind NAT to receive media by relaying through the server.

### 3. Add Security Group Rules

```bash
# TURN signaling
aws ec2 authorize-security-group-ingress \
  --group-id sg-xxx --protocol udp --port 3478 --cidr 0.0.0.0/0

# TURN relay ports
aws ec2 authorize-security-group-ingress \
  --group-id sg-xxx --protocol udp --port 30000-40000 --cidr 0.0.0.0/0
```

### 4. Use Proper API Secret (32+ characters)

```yaml
# All config files
api_key: devkey
api_secret: secret-that-is-at-least-32-characters-long
```

Updated in:
- `config/livekit.ec2.yaml`
- `config/sip.ec2.yaml`
- `config/egress.ec2.yaml`
- `docker-compose.ec2.yml`
- `.env`

### 5. Fix GraphQL Duration Type

```typescript
// src/graphql/resolvers.ts
function transformCall(doc: ICall) {
  return {
    // ...
    duration: Math.round(doc.duration || 0),
    recordingDuration: doc.recordingDuration ? Math.round(doc.recordingDuration) : null,
  };
}
```

### 6. Use Correct SIP Dispatch Rule Type

```typescript
// scripts/setup-livekit-sip.ts

// Before (broken): dispatchRuleDirect with empty room
const dispatchRule: SipDispatchRuleDirect = {
  type: 'direct',
  roomName: '',  // Empty doesn't work!
};

// After (working): dispatchRuleIndividual creates unique rooms
const dispatchRule: SipDispatchRuleIndividual = {
  type: 'individual',
  roomPrefix: 'room-',  // Creates room-1234567890
};
```

---

## Key Learnings

### 1. WebRTC Requires TURN for External Clients

**Why**: WebRTC uses UDP for media transport. UDP doesn't traverse NAT without help.

**When you need TURN**:
- Dashboard accessed from outside the VPC
- Any browser client not on the same network as LiveKit
- Mobile clients
- Clients behind corporate firewalls

**When you might not need TURN**:
- All clients on same VPC/network as LiveKit
- Server-to-server communication (like SIP bridge to LiveKit)

### 2. LiveKit Client/Server Version Compatibility

The `livekit-client` SDK and `livekit-server` must be reasonably version-matched:

| Client Version | Minimum Server Version |
|---------------|----------------------|
| 2.x | 1.5+ |
| 2.5+ | 1.7+ |
| 2.9+ | 1.9+ (recommended) |

Check compatibility when you see errors like:
- `404` on `/rtc/v1/validate`
- `404` on `/rtc` endpoints
- "Protocol version mismatch"

### 3. SIP Dispatch Rule Types

LiveKit SIP has different dispatch rule types:

| Type | Use Case | Room Name |
|------|----------|-----------|
| `dispatchRuleDirect` | Fixed room for all calls | Static room name required |
| `dispatchRuleIndividual` | Unique room per call | Auto-generated with prefix |
| `dispatchRuleCallee` | Room based on called number | Derived from To number |

**For agent-based systems, use `dispatchRuleIndividual`** - it creates a unique room for each call which the agent worker joins.

### 4. GraphQL Type Strictness

GraphQL is strict about types. If your schema says `Int!`, you must return an integer:

```graphql
type HistoricalCall {
  duration: Int!  # Must be integer, not float
}
```

Always validate/transform data at the resolver level before returning.

### 5. Debugging Checklist for Listen-In Issues

1. **Check WebSocket connection**: Does the dashboard connect to LiveKit?
2. **Check audio track subscription**: Is the track subscribed?
3. **Check readyState**:
   - `0` = no data (likely TURN/network issue)
   - `4` = ready to play
4. **Check browser console**: Look for WebRTC/ICE errors
5. **Check LiveKit server logs**: Authentication, room join errors
6. **Check network ports**: Is TURN port accessible?

---

## Debugging Commands Reference

### Check LiveKit Server Status
```bash
ssh ec2-user@IP 'docker logs livekit --tail 50'
```

### Check SIP Bridge Logs
```bash
ssh ec2-user@IP 'docker logs livekit-sip --tail 50'
```

### Check Agent Logs
```bash
ssh ec2-user@IP 'pm2 logs livekit-agent --lines 50'
```

### Verify SIP Configuration
```bash
pnpm tsx scripts/check-sip-config.ts
```

### Test Port Connectivity
```bash
nc -zv 54.198.5.168 7880   # LiveKit WebSocket
nc -zvu 54.198.5.168 3478  # TURN UDP
```

### Restart All Services
```bash
ssh ec2-user@IP 'cd /home/ec2-user/conversational-infra && \
  docker-compose -f docker-compose.ec2.yml down && \
  docker-compose -f docker-compose.ec2.yml up -d'
```

### Redeploy Agent
```bash
export $(grep -v '^#' .env | xargs) && ./scripts/deploy-agent-to-ec2.sh
```

---

## Files Changed in This Fix

| File | Change |
|------|--------|
| `config/livekit.ec2.yaml` | Enabled TURN, updated secret |
| `config/sip.ec2.yaml` | Updated secret |
| `config/egress.ec2.yaml` | Updated secret |
| `docker-compose.ec2.yml` | Latest LiveKit image, updated secret |
| `.env` | Updated secret, SIP trunk/rule IDs |
| `src/graphql/resolvers.ts` | Round duration to Int |
| `scripts/setup-livekit-sip.ts` | Use dispatchRuleIndividual |
| `scripts/check-sip-config.ts` | Updated secret |

---

## Port Reference

| Port | Protocol | Service | Purpose |
|------|----------|---------|---------|
| 7880 | TCP | LiveKit | WebSocket signaling + HTTP API |
| 7881 | TCP | LiveKit | WebRTC TCP fallback |
| 5060 | UDP | SIP Bridge | SIP signaling |
| 3478 | UDP | TURN | TURN signaling |
| 10000-20000 | UDP | LiveKit | WebRTC media (RTP) |
| 30000-40000 | UDP | TURN | TURN relay |

---

## Summary

The listen-in feature required multiple fixes working together:

1. **Server upgrade** for client compatibility
2. **TURN enabled** for NAT traversal
3. **Security group rules** for TURN ports
4. **Proper API secret** for authentication
5. **Correct SIP dispatch rule** for room creation
6. **Type conversion** for GraphQL compatibility

Each fix alone wouldn't have solved the problem - they were all interconnected. The key was systematic debugging from the network layer up through the application layer.

# Deployment Guide

Complete deployment guide for the ClinicaMind Conversational Voice Infrastructure.

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Prerequisites](#prerequisites)
- [Local Development Setup](#local-development-setup)
- [Production Deployment (EC2)](#production-deployment-ec2)
- [Service Reference](#service-reference)
- [Troubleshooting](#troubleshooting)

---

## Architecture Overview

The system runs infrastructure services on EC2 with the voice agent running locally (development) or on EC2 (production).

```mermaid
flowchart TB
    subgraph external["External Services"]
        Caller["Caller"]
        Twilio["Twilio SIP Trunk"]
    end

    subgraph ec2["AWS EC2 (54.198.5.168)"]
        direction TB
        subgraph media["Media Layer"]
            LiveKit["LiveKit Server<br/>:7880"]
            SIP["LiveKit SIP Bridge<br/>:5060 UDP/TCP"]
            Egress["LiveKit Egress<br/>(Recording)"]
        end

        subgraph data["Data Layer"]
            Redis["Redis<br/>:6379"]
            MongoDB["MongoDB<br/>:27017"]
            MinIO["MinIO<br/>:9000"]
        end
    end

    subgraph agent["Voice Agent"]
        AgentLocal["Local Agent<br/>:8081 (dev)"]
        AgentEC2["PM2 Agent<br/>:8081 (prod)"]
    end

    subgraph ai["AI Services (Cloud)"]
        Deepgram["Deepgram<br/>Nova-3 Medical"]
        Groq["Groq<br/>Llama 3.3 70B"]
        Anthropic["Anthropic<br/>Claude 3.5"]
        Cartesia["Cartesia<br/>Sonic TTS"]
    end

    subgraph dashboard["Observability"]
        VoiceDashboard["Voice Dashboard<br/>:3000"]
        GraphQL["GraphQL Server<br/>:4000"]
    end

    Caller <-->|PSTN| Twilio
    Twilio <-->|SIP/RTP| SIP
    SIP <--> LiveKit
    LiveKit <--> AgentLocal
    LiveKit <--> AgentEC2
    AgentLocal & AgentEC2 <--> Deepgram
    AgentLocal & AgentEC2 <--> Groq
    AgentLocal & AgentEC2 <--> Anthropic
    AgentLocal & AgentEC2 <--> Cartesia
    AgentLocal & AgentEC2 --> Redis
    AgentLocal & AgentEC2 --> MongoDB
    Egress --> MinIO
    GraphQL --> Redis
    GraphQL --> MongoDB
    VoiceDashboard --> GraphQL
```

### Call Flow Sequence

```mermaid
sequenceDiagram
    participant C as Caller
    participant T as Twilio
    participant S as LiveKit SIP
    participant L as LiveKit Server
    participant A as Voice Agent
    participant D as Deepgram (STT)
    participant G as Groq/Claude (LLM)
    participant CT as Cartesia (TTS)
    participant R as Redis
    participant M as MongoDB

    C->>T: 1. Dial phone number
    T->>S: 2. SIP INVITE
    S->>L: 3. Create room
    L-->>A: 4. Room created event
    A->>L: 5. Join room
    A->>R: 6. Create call state
    S-->>T: 7. 200 OK (call connected)

    rect rgb(40, 40, 60)
        Note over C,CT: Conversation Loop (~400-500ms latency)
        T->>L: Audio (RTP)
        L->>A: Audio + Krisp NC
        A->>D: Stream audio
        D-->>A: Transcript (streaming)
        A->>G: Generate response
        G-->>A: Response (streaming)
        A->>CT: Text to speech
        CT-->>A: Audio (streaming)
        A->>L: Audio response
        L->>T: Audio (RTP)
        T-->>C: Voice response
        A->>R: Update call state
    end

    Note over A,M: Call ends
    A->>M: Persist call + metrics
    A->>R: Mark call ended
```

---

## Prerequisites

### Required Software

| Software | Version | Purpose |
|----------|---------|---------|
| Node.js | >= 20 | Runtime |
| pnpm | >= 9 | Package manager |
| Docker | Latest | EC2 services |
| AWS CLI | v2 | EC2 management |
| SSH | - | EC2 access |

### Required API Keys

| Service | Purpose | Get Key |
|---------|---------|---------|
| Deepgram | Speech-to-text | [console.deepgram.com](https://console.deepgram.com) |
| Groq | Fast LLM (~200ms) | [console.groq.com](https://console.groq.com) |
| Anthropic | Claude LLM | [console.anthropic.com](https://console.anthropic.com) |
| Cartesia | Text-to-speech | [play.cartesia.ai](https://play.cartesia.ai) |
| Twilio | Telephony/SIP | [console.twilio.com](https://console.twilio.com) |

### EC2 Instance Access

- **IP**: 54.198.5.168
- **User**: ec2-user
- **Key**: `~/.ssh/conversational-dev-key.pem`

```bash
# SSH to EC2
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
```

---

## Local Development Setup

Run the voice agent locally while using EC2 for infrastructure services.

```mermaid
flowchart LR
    subgraph local["Your Machine"]
        Agent["Voice Agent<br/>:8081"]
        Supervisor["Supervisor<br/>:9090"]
        Dashboard["Dashboard<br/>:3000"]
    end

    subgraph ec2["EC2 (54.198.5.168)"]
        LK["LiveKit :7880"]
        Redis["Redis :6379"]
        Mongo["MongoDB :27017"]
    end

    Phone["Your Phone"] --> Twilio --> LK
    LK <--> Agent
    Agent --> Redis
    Agent --> Mongo
    Dashboard --> Redis & Mongo
```

### Step 1: Clone and Install

```bash
git clone <repo-url>
cd conversational-infra
pnpm install
```

### Step 2: Configure Environment

```bash
cp .env.example .env
```

Edit `.env`:

```bash
# Server
PORT=9090
NODE_ENV=development

# LiveKit (EC2)
LIVEKIT_URL=ws://54.198.5.168:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=<your-secret>
LIVEKIT_SIP_TRUNK_ID=<trunk-id>

# Redis (EC2)
REDIS_URL=redis://54.198.5.168:6379

# MongoDB (EC2)
MONGODB_URI=mongodb://54.198.5.168:27017/voice-agent

# MinIO (EC2)
S3_ENDPOINT=http://54.198.5.168:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings

# AI Services
DEEPGRAM_API_KEY=<your-key>
GROQ_API_KEY=gsk_<your-key>
ANTHROPIC_API_KEY=sk-ant-<your-key>
CARTESIA_API_KEY=<your-key>
CARTESIA_VOICE_ID=f9836c6e-a0bd-460e-9d3c-f7299fa60f94

# Twilio
TWILIO_ACCOUNT_SID=AC<your-sid>
TWILIO_AUTH_TOKEN=<your-token>
TWILIO_PHONE_NUMBER=+1<your-number>
```

### Step 3: Verify EC2 Services

```bash
pnpm ec2:status
```

Expected output:
```
✓ LiveKit Server    :7880  healthy
✓ LiveKit SIP       :5060  healthy
✓ LiveKit Egress    :8080  healthy
✓ Redis             :6379  healthy
✓ MongoDB           :27017 healthy
✓ MinIO             :9000  healthy
```

If services are down:
```bash
pnpm ec2:start
```

### Step 4: Setup SIP Trunk (First Time Only)

```bash
pnpm tsx scripts/setup-livekit-sip.ts
```

Note the trunk ID and add to `.env`:
```bash
LIVEKIT_SIP_TRUNK_ID=ST_xxxxx
```

### Step 5: Start Voice Agent

```bash
# Start with supervisor (recommended)
pnpm agent:supervisor

# Or start directly (no auto-restart)
pnpm agent:livekit:dev
```

### Step 6: Start Voice Dashboard (Optional)

```bash
cd ../voice-dashboard
pnpm install

# Start GraphQL server (terminal 1)
cd server && pnpm dev

# Start frontend (terminal 2)
pnpm dev
```

Access at: http://localhost:3000

### Step 7: Test Call

1. Call your Twilio phone number
2. Watch agent logs for activity
3. View call in dashboard

### Managing Local vs EC2 Agents

Both local and EC2 agents connect to the same LiveKit server. When both are running, they compete for calls (EC2 typically wins due to lower latency).

**Stop EC2 agent for local testing:**
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 stop livekit-agent"
```

**Start EC2 agent:**
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 start livekit-agent"
```

**Check EC2 agent status:**
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 list"
```

**View EC2 agent logs:**
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 logs livekit-agent --lines 100"
```

### Infrastructure Visibility

The Voice Dashboard shows which infrastructure is handling calls:
- **Sidebar**: Shows "Local" or "EC2" based on the connected LiveKit server
- **Call Detail**: Shows `infraSource` and `infraHostname` for each call
- **Agent Version**: Tracked in call metadata (e.g., `v0.2.0`)

---

## Production Deployment (EC2)

Deploy everything to EC2 for production use.

```mermaid
flowchart TB
    subgraph ec2["AWS EC2 (54.198.5.168)"]
        subgraph docker["Docker Compose"]
            LiveKit["LiveKit Server"]
            SIP["LiveKit SIP"]
            Egress["LiveKit Egress"]
            Redis["Redis"]
            MongoDB["MongoDB"]
            MinIO["MinIO"]
        end

        subgraph pm2["PM2"]
            Agent["livekit-agent"]
        end
    end

    Twilio --> SIP
    SIP <--> LiveKit
    LiveKit <--> Agent
    Agent --> Redis
    Agent --> MongoDB
    Egress --> MinIO
```

### Step 1: SSH to EC2

```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
```

> **Note:** The `pnpm ec2:ssh` script may not work if the EC2 instance name doesn't match. Use the direct SSH command above.

### Step 2: Sync Configuration

From local machine:
```bash
pnpm ec2:sync
```

### Step 3: Start Docker Services

On EC2:
```bash
cd ~/conversational-infra
docker-compose -f docker-compose.ec2.yaml up -d
docker ps
```

### Step 4: Deploy Voice Agent

From local machine:
```bash
# Ensure required env vars are set
export DEEPGRAM_API_KEY=<your-key>
export CARTESIA_API_KEY=<your-key>
export GROQ_API_KEY=<your-key>

# Deploy
pnpm agent:deploy
# or
./scripts/deploy-agent-to-ec2.sh
```

This script:
1. Syncs code to EC2 (excluding node_modules, .git)
2. Creates production `.env` from environment variables
3. Installs dependencies on EC2
4. Restarts the agent with PM2

### Step 5: Verify Deployment

```bash
# PM2 status
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 list"

# Agent logs
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "pm2 logs livekit-agent --lines 50"

# Check version
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168 "cd ~/conversational-infra && cat package.json | grep version"
```

### Step 6: Configure Twilio SIP Trunk

1. Go to [Twilio Console](https://console.twilio.com) > Elastic SIP Trunking
2. Select your trunk > Origination
3. Add URI: `sip:54.198.5.168:5060`
4. Priority: 10, Weight: 10

### Step 7: Deploy nginx Configuration

nginx proxies external traffic (HTTPS/WSS) to internal localhost services.

**Critical**: See [Internal vs Public URLs](./internal-vs-public-urls.md) for why this matters.

From local machine:
```bash
# Copy nginx config to EC2
scp -i ~/.ssh/conversational-dev-key.pem \
  infra/voice-dashboard/nginx.conf \
  ec2-user@54.198.5.168:/tmp/convo-infra.conf

# SSH and apply
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168

# Backup existing config (first time only)
sudo cp /etc/nginx/conf.d/convo-infra.conf /etc/nginx/conf.d/convo-infra.conf.bak 2>/dev/null || true

# Apply new config
sudo cp /tmp/convo-infra.conf /etc/nginx/conf.d/convo-infra.conf
sudo nginx -t && sudo systemctl reload nginx
```

The nginx config handles:
- `/graphql` → `localhost:4000` (voice-dashboard API)
- `/audio/*` → `localhost:4000` (recording proxy)
- `/livekit/*` → `localhost:7880` (LiveKit WebSocket for Listen In)

### Step 8: Deploy Voice Dashboard Server

The voice-dashboard server provides the GraphQL API for the Amplify frontend.

From local machine (in voice-dashboard repo):
```bash
cd ../voice-dashboard/server

# Build
pnpm build

# Deploy to EC2
rsync -avz --exclude node_modules \
  -e "ssh -i ~/.ssh/conversational-dev-key.pem" \
  . ec2-user@54.198.5.168:~/voice-dashboard-server/

# SSH and start
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
cd ~/voice-dashboard-server
cp .env.production .env
pnpm install --prod
pm2 restart dashboard-server || pm2 start "node dist/index.js" --name dashboard-server
pm2 save
```

### Step 9: Enable Persistence

On EC2:
```bash
# Docker starts on boot
sudo systemctl enable docker

# PM2 saves and restores processes
pm2 save
pm2 startup
# Run the command it outputs
```

---

## Service Reference

### Port Map

| Service | Port | Protocol | Purpose |
|---------|------|----------|---------|
| LiveKit Server | 7880 | TCP/WS | WebRTC signaling |
| LiveKit Server | 7881 | TCP | WebRTC |
| LiveKit Server | 7882 | UDP | WebRTC |
| LiveKit SIP | 5060 | UDP/TCP | SIP signaling |
| LiveKit SIP | 10000-20000 | UDP | RTP media |
| Redis | 6379 | TCP | State storage |
| MongoDB | 27017 | TCP | Call history |
| MinIO | 9000 | TCP | Recording storage |
| MinIO Console | 9001 | TCP | Web UI |
| Voice Agent | 8081 | TCP | Agent health |
| Supervisor | 9090 | TCP | Supervisor health |
| GraphQL | 4000 | TCP | Dashboard API |
| Dashboard | 3000 | TCP | Web UI |

### Health Checks

```bash
# LiveKit
curl http://54.198.5.168:7880/

# Redis
redis-cli -h 54.198.5.168 ping

# MongoDB
mongosh "mongodb://54.198.5.168:27017" --eval "db.runCommand({ping:1})"

# Agent
curl http://localhost:8081/health

# Supervisor
curl http://localhost:9090/health
```

### Common Commands

```bash
# EC2 Management
pnpm ec2:setup          # Create instance
pnpm ec2:sync           # Sync configs
pnpm ec2:start          # Start services
pnpm ec2:stop           # Stop services
pnpm ec2:status         # Health check
pnpm ec2:logs           # View logs
pnpm ec2:ssh            # SSH access

# Agent
pnpm agent:supervisor   # Start with supervisor
pnpm agent:livekit:dev  # Start directly

# SIP
pnpm tsx scripts/setup-livekit-sip.ts      # Create trunk
pnpm tsx scripts/list-sip-trunks.ts        # List trunks

# Testing
pnpm tsx scripts/dial-test.ts +1XXXXXXXXXX # Outbound call
```

---

## Troubleshooting

### Call Not Connecting

```mermaid
flowchart TD
    A[Call not connecting] --> B{Check SIP logs}
    B -->|flood rejection| C[Missing trunk or scanner]
    B -->|no logs| D[Twilio config wrong]
    B -->|timeout| E[Firewall issue]

    C --> C1[Run setup-livekit-sip.ts]
    C --> C2[Block scanner IP]
    D --> D1[Check origination URI]
    E --> E1[Check ports 5060, 10000-20000]
```

**Check SIP logs:**
```bash
pnpm ec2:ssh 'docker logs livekit-sip --tail 100'
```

**Recreate trunk:**
```bash
pnpm tsx scripts/setup-livekit-sip.ts
```

**Block scanner:**
```bash
pnpm ec2:ssh 'sudo iptables -A INPUT -s <ip> -j DROP'
```

### Agent Not Joining

```bash
# Check agent logs
tail -f /tmp/agent-output.log

# Verify LiveKit
curl http://54.198.5.168:7880/

# Check port
lsof -i :8081
```

### No Audio

1. Verify Krisp enabled
2. Check RTP ports (10000-20000 UDP)
3. Verify API keys

### Dashboard Empty

1. Check GraphQL on :4000
2. Verify Redis connection
3. Check MongoDB connection

```bash
# Test GraphQL
curl http://localhost:4000/graphql \
  -H "Content-Type: application/json" \
  -d '{"query":"{ activeCalls { id } }"}'
```

---

## Environment Variables Reference

```bash
# Required
LIVEKIT_URL=ws://54.198.5.168:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=<secret>
LIVEKIT_SIP_TRUNK_ID=ST_xxxxx
REDIS_URL=redis://54.198.5.168:6379
MONGODB_URI=mongodb://54.198.5.168:27017/voice-agent
DEEPGRAM_API_KEY=<key>
GROQ_API_KEY=gsk_<key>
ANTHROPIC_API_KEY=sk-ant-<key>
CARTESIA_API_KEY=<key>
CARTESIA_VOICE_ID=f9836c6e-a0bd-460e-9d3c-f7299fa60f94
TWILIO_ACCOUNT_SID=AC<sid>
TWILIO_AUTH_TOKEN=<token>
TWILIO_PHONE_NUMBER=+1<number>

# Optional
S3_ENDPOINT=http://54.198.5.168:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings
NODE_ENV=development
PORT=9090
LOG_LEVEL=debug
```

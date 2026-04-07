# ClinicaMind Conversational Voice Infrastructure

A high-performance, HIPAA-compliant voice AI system for healthcare scheduling. Features sub-500ms response latency, intelligent turn detection, enterprise-grade noise cancellation, real-time observability, and call recording.

## Features

- **Ultra-Low Latency**: ~400-500ms end-to-end response time
- **Context-Aware Turn Detection**: LiveKit MultilingualModel understands "let me think" pauses
- **Krisp Noise Cancellation**: Background voice cancellation via LiveKit
- **Medical-Grade STT**: Deepgram Nova-3 Medical with 30% better accuracy
- **Fast LLM**: Groq (Llama 3.3 70B) with ~200ms TTFB or Claude 3.5 for complex queries
- **Streaming TTS**: Cartesia WebSocket streaming with ~160ms TTFB
- **Dynamic TTS Pacing**: Matches agent speech speed to caller's pace
- **Real-time Dashboard**: Monitor active calls, listen-in, view transcripts
- **Call Recording**: LiveKit Egress with MinIO/S3 storage
- **Call History**: MongoDB persistence with full transcripts and metrics
- **HIPAA Compliant**: Secure handling of patient health information

## Architecture

```mermaid
flowchart TB
    subgraph external["External"]
        Caller["Caller<br/>(Phone)"]
        Twilio["Twilio<br/>SIP Trunk"]
    end

    subgraph ec2["AWS EC2 (54.198.5.168)"]
        LiveKit["LiveKit Server<br/>:7880"]
        SIP["LiveKit SIP<br/>:5060"]
        Egress["LiveKit Egress"]
        Redis["Redis<br/>:6379"]
        MongoDB["MongoDB<br/>:27017"]
        MinIO["MinIO<br/>:9000"]
    end

    subgraph agent["Voice Agent"]
        AgentLocal["Local (dev)"]
        AgentProd["PM2 (prod)"]
    end

    subgraph apis["AI Services"]
        Deepgram["Deepgram<br/>Nova-3 Medical"]
        Groq["Groq<br/>Llama 3.3 70B"]
        Claude["Claude 3.5<br/>Sonnet"]
        Cartesia["Cartesia<br/>Sonic TTS"]
    end

    subgraph dashboard["Observability"]
        VoiceDash["Voice Dashboard<br/>:3000"]
        GraphQL["GraphQL API<br/>:4000"]
    end

    Caller <-->|PSTN| Twilio
    Twilio <-->|SIP/RTP| SIP
    SIP <--> LiveKit
    LiveKit <--> AgentLocal
    LiveKit <--> AgentProd
    AgentLocal & AgentProd <--> Deepgram
    AgentLocal & AgentProd <--> Groq
    AgentLocal & AgentProd <--> Claude
    AgentLocal & AgentProd <--> Cartesia
    AgentLocal & AgentProd --> Redis
    AgentLocal & AgentProd --> MongoDB
    Egress --> MinIO
    GraphQL --> Redis
    GraphQL --> MongoDB
    VoiceDash --> GraphQL
```

## Call Flow

```mermaid
sequenceDiagram
    participant C as Caller
    participant T as Twilio
    participant S as LiveKit SIP
    participant L as LiveKit
    participant A as Agent
    participant AI as AI APIs
    participant DB as Storage

    C->>T: 1. Dial phone number
    T->>S: 2. SIP INVITE
    S->>L: 3. Create room
    L->>A: 4. Dispatch job
    A->>L: 5. Join room
    A->>DB: 6. Create call state
    S-->>T: 7. 200 OK
    T-->>C: 8. Connected

    rect rgb(40, 40, 60)
        Note over C,AI: Conversation Loop (~400-500ms)
        T->>L: Audio (RTP)
        L->>A: Audio + Krisp NC
        A->>AI: STT (Deepgram)
        AI-->>A: Transcript
        A->>AI: LLM (Groq/Claude)
        AI-->>A: Response
        A->>AI: TTS (Cartesia)
        AI-->>A: Audio
        A->>L: Audio
        L->>T: Audio (RTP)
        T-->>C: Response
    end

    Note over A,DB: Call ends
    A->>DB: Persist call + metrics
```

## Quick Start

### Prerequisites

- Node.js >= 20
- pnpm >= 9
- SSH access to EC2 (54.198.5.168)
- API Keys: Deepgram, Groq, Anthropic, Cartesia, Twilio

### Installation

```bash
git clone <repo-url>
cd conversational-infra
pnpm install
cp .env.example .env
# Edit .env with your API keys
```

### Local Development

```bash
# 1. Verify EC2 services are running
pnpm ec2:status

# 2. Setup SIP trunk (first time only)
pnpm tsx scripts/setup-livekit-sip.ts

# 3. Start voice agent
pnpm agent:supervisor

# 4. Make a test call to your Twilio number
```

### Production Deployment

```bash
# 1. Sync config to EC2
pnpm ec2:sync

# 2. Start Docker services on EC2
pnpm ec2:start

# 3. Deploy agent to EC2
./scripts/deploy-agent-to-ec2.sh

# 4. Verify deployment
pnpm ec2:status
```

See [Deployment Guide](./docs/deployment.md) for detailed instructions.

## EC2 Services

| Service | Port | Purpose |
|---------|------|---------|
| LiveKit Server | 7880 | WebRTC signaling |
| LiveKit SIP | 5060 | SIP bridge |
| LiveKit Egress | - | Call recording |
| Redis | 6379 | Call state |
| MongoDB | 27017 | Call history |
| MinIO | 9000 | Recording storage |

## Voice Dashboard

Real-time observability for call center operations.

```mermaid
flowchart LR
    subgraph dashboard["Voice Dashboard :3000"]
        Live["Live Dashboard"]
        History["Call History"]
        Detail["Call Detail"]
        ListenIn["Listen-In"]
    end

    subgraph data["Data Sources"]
        Redis["Redis<br/>(Active Calls)"]
        MongoDB["MongoDB<br/>(History)"]
        LiveKit["LiveKit<br/>(Audio)"]
    end

    Live --> Redis
    History --> MongoDB
    Detail --> MongoDB
    ListenIn --> LiveKit
```

**Features:**
- Real-time active calls monitoring
- Live transcript updates with speaker diarization
- Listen-in capability via LiveKit WebRTC
- Call history with filtering and search
- Call detail with recording playback
- Performance metrics and configuration snapshot

## Latency Performance

| Component | Latency | Target |
|-----------|---------|--------|
| STT (Deepgram Nova-3) | ~0ms* | <200ms |
| LLM TTFB (Groq) | ~160-220ms | <300ms |
| TTS TTFB (Cartesia) | ~150-200ms | <200ms |
| **E2E to First Audio** | **~400-500ms** | <900ms |

*STT latency is effectively 0ms due to streaming - transcripts arrive as user speaks.

## Technology Stack

| Component | Technology | Purpose |
|-----------|------------|---------|
| STT | Deepgram Nova-3 Medical | Speech-to-text with medical vocabulary |
| Turn Detection | LiveKit MultilingualModel | Context-aware turn detection, handles "let me think" |
| LLM (Fast) | Groq Llama 3.3 70B | Quick responses (~200ms TTFB) |
| LLM (Complex) | Claude 3.5 Sonnet | Complex medical queries |
| TTS | Cartesia Sonic | WebSocket streaming synthesis |
| Noise Cancellation | Krisp via LiveKit | Background voice cancellation |
| Media Server | LiveKit | SIP bridge, rooms, recording |
| Telephony | Twilio SIP → LiveKit | Phone number routing |
| State | Redis | Call state, conversation history |
| Database | MongoDB | Call history, transcripts |
| Storage | MinIO/S3 | Call recordings |
| Dashboard | React + Vite | Real-time monitoring UI |

## Project Structure

```
conversational-infra/
├── src/
│   ├── config/              # Zod-validated configuration
│   ├── agent/               # Conversation orchestration, prompts
│   ├── pipeline/            # STT, TTS, VAD providers
│   ├── state/               # Redis call state management
│   ├── db/                  # MongoDB models and services
│   ├── recording/           # LiveKit Egress, storage
│   ├── livekit/             # Room manager, SIP bridge
│   └── health/              # Health check endpoints
├── workers/
│   ├── livekit-agent.ts     # Main voice agent
│   └── agent-supervisor.ts  # Agent lifecycle manager
├── scripts/
│   ├── setup-livekit-sip.ts # SIP trunk setup
│   ├── deploy-agent-to-ec2.sh
│   └── dial-test.ts         # Outbound test calls
├── config/
│   ├── livekit.ec2.yaml     # LiveKit server config
│   ├── sip.ec2.yaml         # SIP bridge config
│   └── egress.ec2.yaml      # Egress config
├── voice-infra-ui/          # Infrastructure monitoring UI
└── docs/                    # Documentation
```

## Scripts

```bash
# Development
pnpm dev                    # Start backend server
pnpm agent:supervisor       # Start agent with supervisor
pnpm agent:livekit:dev      # Start agent directly

# EC2 Management
pnpm ec2:setup              # Create EC2 instance
pnpm ec2:sync               # Sync config files
pnpm ec2:start              # Start Docker services
pnpm ec2:stop               # Stop Docker services
pnpm ec2:status             # Check service health
pnpm ec2:logs               # View container logs
pnpm ec2:ssh                # SSH into instance

# SIP Management
pnpm tsx scripts/setup-livekit-sip.ts     # Create trunk
pnpm tsx scripts/list-sip-trunks.ts       # List trunks

# Testing
pnpm tsx scripts/dial-test.ts +1XXXXXXXXXX  # Outbound call
pnpm test                                    # Run tests
pnpm typecheck                               # Type checking
```

## Environment Variables

```bash
# Server
PORT=9090
NODE_ENV=development

# LiveKit (EC2)
LIVEKIT_URL=ws://54.198.5.168:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=<secret>
LIVEKIT_SIP_TRUNK_ID=ST_xxxxx

# Data (EC2)
REDIS_URL=redis://54.198.5.168:6379
MONGODB_URI=mongodb://54.198.5.168:27017/voice-agent

# Storage (EC2)
S3_ENDPOINT=http://54.198.5.168:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings

# AI Services
DEEPGRAM_API_KEY=...
GROQ_API_KEY=gsk_...
ANTHROPIC_API_KEY=sk-ant-...
CARTESIA_API_KEY=...
CARTESIA_VOICE_ID=f9836c6e-a0bd-460e-9d3c-f7299fa60f94

# Twilio
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_PHONE_NUMBER=+1...
```

## Documentation

- [Deployment Guide](./docs/deployment.md) - Local and production setup
- [Architecture](./docs/architecture.md) - System design and data flow
- [API Reference](./docs/api-reference.md) - GraphQL API documentation
- [Latency Strategy](./docs/latency-strategy.md) - Optimization techniques
- [Conversation Design](./docs/conversation-design.md) - Dialog flow and prompts
- [Outbound Calls](./docs/outbound-calls.md) - Batch processing and queues

## License

Proprietary - ClinicaMind Inc.

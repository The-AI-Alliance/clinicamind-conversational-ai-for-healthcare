# ClinicaMind Conversational Voice Infrastructure

## Documentation Index

Welcome to the ClinicaMind Conversational Voice Infrastructure documentation. This system provides HIPAA-compliant, ultra-low-latency voice AI for healthcare scheduling communications.

```mermaid
flowchart LR
    subgraph input["Input"]
        Phone["📞 Phone Call"]
    end

    subgraph telephony["Telephony"]
        Twilio["Twilio"]
    end

    subgraph media["Media Server"]
        LiveKit["LiveKit + Krisp"]
    end

    subgraph ai["AI Pipeline"]
        STT["Deepgram<br/>Nova-3 Medical"]
        LLM["Groq/Claude"]
        TTS["Cartesia<br/>Sonic"]
    end

    subgraph storage["Storage"]
        Redis["Redis"]
        S3["S3/MinIO"]
    end

    Phone <--> Twilio
    Twilio <--> LiveKit
    LiveKit <--> STT
    STT --> LLM
    LLM --> TTS
    TTS --> LiveKit
    LiveKit --> Redis
    LiveKit --> S3
```

### Quick Links

| Document | Description |
|----------|-------------|
| [Architecture](./architecture.md) | System architecture, components, and data flow |
| [Latency Strategy](./latency-strategy.md) | Sub-500ms latency optimization techniques |
| [Deployment](./deployment.md) | Local development and production deployment |
| [AWS Deployment](./aws-deployment-guide.md) | EC2 deployment, security groups, firewalld |
| [SSL/TLS Certificates](./ssl-certificates.md) | Let's Encrypt setup and nginx TLS configuration |
| [Outbound Calls](./outbound-calls.md) | Batch processing, queue system, and retry logic |
| [API Reference](./api-reference.md) | REST endpoints and programmatic API |
| [Conversation Design](./conversation-design.md) | Conversation flow and guardrails |

### Getting Started

1. **Setup Environment**
   ```bash
   cp .env.example .env
   # Edit .env with your API keys
   ```

2. **Start Infrastructure**
   ```bash
   docker-compose up -d
   ```

3. **Run Server**
   ```bash
   pnpm install
   pnpm dev
   ```

4. **Run LiveKit Agent with Krisp** (Optional - for best audio quality)
   ```bash
   pnpm agent:livekit:dev
   ```

5. **Monitor Calls**
   ```bash
   pnpm tsx scripts/monitor.ts
   ```

6. **Test Health**
   ```bash
   curl http://localhost:9090/voice/health/ready
   ```

### Key Features

- **Sub-500ms Latency**: Optimized voice pipeline with ~400-500ms E2E response time
- **Context-Aware Turn Detection**: LiveKit MultilingualModel handles "let me think" pauses
- **Krisp Noise Cancellation**: Background voice cancellation removes noise and other speakers
- **Medical-Grade STT**: Deepgram Nova-3 Medical with 30% better accuracy than Nova-2
- **Fast LLM**: Groq Llama 3.3 70B with ~200ms TTFB
- **Streaming TTS**: Cartesia WebSocket streaming with ~160ms TTFB
- **Dynamic TTS Pacing**: Agent speech speed matches caller's pace
- **HIPAA Compliant**: Secure handling of patient health information
- **Full Recording**: Call recording with transcript storage
- **Outbound Campaigns**: Batch processing for 100-250 calls/day with intelligent retry logic
- **Call Queue System**: Priority-based queue with configurable retry policies
- **Human Escalation**: Automatic escalation when retries exhausted

### Technology Stack

| Component | Technology | Notes |
|-----------|------------|-------|
| STT | Deepgram Nova-3 Medical | 30% better accuracy, noise-robust |
| Turn Detection | LiveKit MultilingualModel | Context-aware, handles hesitation markers |
| LLM (Fast) | Groq Llama 3.3 70B | ~200ms TTFB for simple queries |
| LLM (Thorough) | Claude Sonnet | Complex medical questions |
| TTS | Cartesia Sonic | WebSocket streaming, ~160ms TTFB, dynamic pacing |
| Noise Cancellation | Krisp via LiveKit | Background voice cancellation |
| Media Server | LiveKit (self-hosted) | SIP bridge, rooms, egress |
| Telephony | Twilio SIP → LiveKit | Phone number routing |
| State | Redis | Call state, conversation history |
| Storage | S3/MinIO | Recording storage |

### Latency Breakdown

| Stage | Typical | Target |
|-------|---------|--------|
| STT (streaming) | ~0ms* | <200ms |
| LLM TTFB (Groq) | 160-220ms | <300ms |
| TTS TTFB (Cartesia) | 150-200ms | <200ms |
| **E2E to First Audio** | **400-500ms** | <900ms |

*STT latency is effectively 0ms because transcripts stream as the user speaks.

### Project Structure

```
conversational-infra/
├── src/
│   ├── config/          # Zod-validated configuration
│   ├── pipeline/        # STT (Deepgram), TTS (Cartesia), VAD (Silero)
│   ├── agent/           # Voice agents, orchestration, state machine
│   ├── livekit/         # Room manager, SIP bridge with Krisp
│   ├── telephony/       # Twilio MediaStreams, webhooks
│   ├── recording/       # LiveKit Egress, S3 storage
│   ├── observability/   # Pino logging, latency tracking
│   ├── api/             # Fastify plugin and routes
│   ├── ehr/             # Backend client
│   ├── queue/           # Call queue service for outbound campaigns
│   ├── retry/           # Retry engine with disposition-based rules
│   ├── resilience/      # Circuit breaker and rate limiter
│   └── db/              # MongoDB models (Call, CallQueueItem, RetryPolicy)
├── workers/
│   ├── agent-worker.ts      # Basic agent worker
│   ├── livekit-agent.ts     # LiveKit agent with Krisp
│   ├── agent-supervisor.ts  # Agent supervisor with heartbeat
│   └── batch-processor.ts   # Outbound call batch processor
├── scripts/
│   └── monitor.ts       # Real-time call monitoring
├── tests/               # Unit and integration tests
├── config/              # LiveKit, SIP, Egress YAML configs
└── docs/                # This documentation
```

### Two Operating Modes

**Mode 1: Direct Twilio MediaStreams**
- Fastest setup, lowest infrastructure
- Good noise handling via Nova-3 Medical

```mermaid
flowchart LR
    A[Twilio] <-->|WebSocket| B[Server] <--> C[Deepgram/Groq/Cartesia]
```

**Mode 2: LiveKit + Krisp**
- Best audio quality with background voice cancellation
- Removes background noise AND other speakers

```mermaid
flowchart LR
    A[Twilio SIP] <--> B[LiveKit] <--> C[Agent + Krisp] <--> D[STT/LLM/TTS]
```

### Support

For issues and questions:
- GitHub Issues: [Link to repo]
- Internal Slack: #voice-infra

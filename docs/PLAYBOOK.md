# Conversational Voice Infrastructure - Team Playbook

A guide for running and testing the ClinicaMind conversational voice infrastructure.

## Overview

This package provides a LiveKit-based conversational AI voice pipeline for HIPAA-compliant healthcare communications. It replaces ElevenLabs with a modular architecture:

| Component | Technology | Purpose |
|-----------|------------|---------|
| HTTP Server | Fastify | Webhook handling, API |
| STT | Deepgram Nova-2 Medical | Speech-to-text (~200ms) |
| TTS | Cartesia Sonic | Text-to-speech (~80ms TTFB) |
| LLM | Claude (Anthropic) | Conversation intelligence |
| Telephony | Twilio | SIP trunk, phone numbers |
| Media Server | LiveKit | Real-time audio rooms |
| State | Redis | Session/conversation cache |
| Storage | S3/MinIO | Call recordings |

## Project Structure

```
conversational-infra/
├── src/
│   ├── server.ts              # Standalone Fastify server entry point
│   ├── index.ts               # Library exports
│   ├── config/config.ts       # Zod-validated configuration
│   ├── api/                   # Fastify plugin & routes
│   │   ├── plugin.ts          # Main voice plugin
│   │   └── routes/
│   │       ├── webhooks.ts    # Twilio/LiveKit webhooks
│   │       └── health.ts      # Health check endpoints
│   ├── telephony/twilio/      # Twilio integration
│   │   ├── adapter.ts         # Twilio client wrapper
│   │   ├── webhook.handler.ts # Inbound/status handlers
│   │   └── twiml.builder.ts   # TwiML response generators
│   ├── pipeline/              # Voice processing
│   │   ├── stt/               # Speech-to-text providers
│   │   ├── tts/               # Text-to-speech providers
│   │   └── vad/               # Voice activity detection
│   ├── agent/                 # Conversation agent
│   │   ├── worker.ts          # Agent worker process
│   │   └── orchestration/     # LLM integration
│   ├── livekit/               # LiveKit integration
│   ├── observability/         # Logging, metrics
│   └── state/                 # Redis client
├── scripts/                   # Utility scripts
├── workers/                   # Background workers
└── tests/                     # Unit & integration tests
```

## Quick Start

### Prerequisites

- Node.js 20+
- pnpm 9+
- ngrok account (for local testing with Twilio)

### 1. Install Dependencies

```bash
cd conversational-infra
pnpm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Required environment variables:

```env
# Twilio (required for phone calls)
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_PHONE_NUMBER=+14155551234

# Deepgram (required for STT)
DEEPGRAM_API_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx

# Cartesia (required for TTS)
CARTESIA_API_KEY=sk_car_xxxxxxxxxxxxxxxxxxxxxxxx
CARTESIA_VOICE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

# Anthropic (required for LLM)
ANTHROPIC_API_KEY=sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxx

# Server
METRICS_PORT=9090
LOG_LEVEL=debug
```

### 3. Build the Project

```bash
pnpm build
```

### 4. Run Tests

```bash
# Unit tests
pnpm test

# With coverage
pnpm test:coverage
```

## Running the Server

### Development Mode (with hot reload)

```bash
pnpm dev
```

Server starts at `http://localhost:9090`

### Production Mode

```bash
pnpm build
pnpm start
```

## Testing with Phone Calls

### Step 1: Start the Server

```bash
pnpm dev
```

### Step 2: Start ngrok Tunnel

In a new terminal:

```bash
# First time only - configure auth token
ngrok config add-authtoken YOUR_NGROK_TOKEN

# Start tunnel
ngrok http 9090
```

Note the HTTPS URL (e.g., `https://abc123.ngrok-free.app`)

### Step 3: Configure Twilio Webhook

Update your Twilio phone number's webhook URL:

**Option A: Via Twilio Console**
1. Go to https://console.twilio.com/us1/develop/phone-numbers/manage/incoming
2. Click your phone number
3. Set "A Call Comes In" webhook to: `https://YOUR-NGROK-URL/voice/webhooks/twilio/inbound`
4. Set method to POST
5. Save

**Option B: Via API**

```bash
curl -X POST "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/IncomingPhoneNumbers/$PHONE_NUMBER_SID.json" \
  -u "$TWILIO_ACCOUNT_SID:$TWILIO_AUTH_TOKEN" \
  -d "VoiceUrl=https://YOUR-NGROK-URL/voice/webhooks/twilio/inbound" \
  -d "VoiceMethod=POST" \
  -d "StatusCallback=https://YOUR-NGROK-URL/voice/webhooks/twilio/status" \
  -d "StatusCallbackMethod=POST"
```

### Step 4: Make a Test Call

Call your Twilio phone number. You should hear:

> "Hello! Thank you for calling ClinicaMind. This is a test of the voice infrastructure. Your call was received from [your number]. Have a great day!"

## API Endpoints

### Health Checks

```bash
# Basic health
curl http://localhost:9090/voice/health

# Readiness (checks dependencies)
curl http://localhost:9090/voice/health/ready

# Liveness
curl http://localhost:9090/voice/health/live
```

### Webhooks

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/voice/webhooks/twilio/inbound` | POST | Handle incoming calls |
| `/voice/webhooks/twilio/status` | POST | Call status updates |
| `/voice/webhooks/twilio/connect` | POST | Outbound call connect |
| `/voice/webhooks/livekit` | POST | LiveKit room events |

## Testing Components

### Test Individual Providers

```bash
pnpm run test:components
```

This tests connectivity to:
- Deepgram (STT)
- Cartesia (TTS)
- Anthropic (LLM)

### Simulate a Conversation

```bash
pnpm run simulate
```

Interactive CLI to test the STT → LLM → TTS pipeline without phone calls.

## Troubleshooting

### Server won't start - Port in use

```bash
# Find and kill process on port 9090
lsof -ti :9090 | xargs kill -9
```

### Twilio webhook returns 404

Make sure the webhook URL includes `/voice` prefix:
- Correct: `https://xxx.ngrok-free.app/voice/webhooks/twilio/inbound`
- Wrong: `https://xxx.ngrok-free.app/webhooks/twilio/inbound`

### Twilio webhook returns 415 Unsupported Media Type

The server needs `@fastify/formbody` to parse Twilio's form data. This is already configured in `server.ts`.

### ngrok tunnel not working

1. Check ngrok is running: `curl http://localhost:4040/api/tunnels`
2. Verify the tunnel URL in Twilio matches ngrok's output
3. Test locally first: `curl -X POST http://localhost:9090/voice/webhooks/twilio/inbound -H "Content-Type: application/x-www-form-urlencoded" -d "CallSid=TEST&From=+1555&To=+1555&Direction=inbound&CallStatus=ringing"`

### "SIP not configured" in logs

This is expected when `TWILIO_SIP_DOMAIN` is not set. The server falls back to a simple TwiML greeting instead of routing to LiveKit. To enable full conversational AI, configure LiveKit SIP bridge.

## Architecture

### Current Flow (Test Mode)

```mermaid
flowchart LR
    A[Phone Call] --> B[Twilio] --> C[Webhook] --> D[Server] --> E[TwiML Response] --> F[Twilio plays greeting]
```

### Target Flow (Full Pipeline)

```mermaid
flowchart TB
    A[Phone Call] --> B[Twilio]
    B --> C[SIP]
    C --> D[LiveKit Room]
    D --> E[Agent Worker]

    subgraph pipeline["Voice Pipeline"]
        E --> F[Deepgram STT]
        F --> G[Groq/Claude LLM]
        G --> H[Cartesia TTS]
    end

    H --> I[Audio back to caller]
```

## Scripts Reference

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start dev server with hot reload |
| `pnpm build` | Compile TypeScript |
| `pnpm start` | Run compiled server |
| `pnpm test` | Run unit tests |
| `pnpm test:watch` | Run tests in watch mode |
| `pnpm test:coverage` | Run tests with coverage |
| `pnpm test:components` | Test external provider connectivity |
| `pnpm simulate` | Interactive conversation simulation |
| `pnpm lint` | Run ESLint |
| `pnpm typecheck` | TypeScript type checking |

## Next Steps

To enable full conversational AI (not just greeting playback):

1. **Set up LiveKit** - Deploy LiveKit server or use LiveKit Cloud
2. **Configure SIP Bridge** - Connect Twilio to LiveKit via SIP
3. **Start Agent Worker** - Run `pnpm worker` to handle conversations
4. **Configure dispatch rules** - Route calls to appropriate agents

See the implementation plan in `.claude/plans/` for detailed architecture.

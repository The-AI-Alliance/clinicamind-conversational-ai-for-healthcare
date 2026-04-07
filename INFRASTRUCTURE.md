# Infrastructure Architecture

> **Last Updated:** 2026-02-01

## Overview

The conversational AI system consists of two main repositories and external services running on EC2.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              EC2 Instance                                   │
│                           (54.198.5.168)                                    │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐        │
│  │   Redis     │  │   MongoDB   │  │   MinIO     │  │   LiveKit   │        │
│  │   :6379     │  │   :27017    │  │   :9000     │  │   :7880     │        │
│  └─────────────┘  └─────────────┘  └─────────────┘  └─────────────┘        │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    │ Network
                                    │
┌─────────────────────────────────────────────────────────────────────────────┐
│                            Local Development                                │
│                                                                             │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                      conversational-infra                            │   │
│  │                                                                      │   │
│  │  ┌─────────────────┐                                                │   │
│  │  │  Agent Worker   │  Handles voice calls via LiveKit               │   │
│  │  │  (Supervisor)   │  STT/LLM/TTS pipeline                          │   │
│  │  └─────────────────┘                                                │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                             │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                        voice-dashboard                               │   │
│  │                                                                      │   │
│  │  ┌─────────────────┐    ┌─────────────────┐                         │   │
│  │  │  Dashboard API  │    │    Frontend     │                         │   │
│  │  │   (Port 4000)   │◄───│   (Port 5173)   │                         │   │
│  │  └─────────────────┘    └─────────────────┘                         │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Components

### EC2 Services (54.198.5.168)

| Service | Port | Purpose |
|---------|------|---------|
| Redis | 6379 | Call state, real-time data |
| MongoDB | 27017 | Historical call records, voice profiles |
| MinIO (S3) | 9000 | Audio recordings, transcripts |
| LiveKit | 7880 | Real-time voice/video infrastructure |

### conversational-infra (Local)

The core voice agent infrastructure.

| Component | Purpose |
|-----------|---------|
| Agent Supervisor | Manages agent worker lifecycle, auto-restarts on crash |
| Agent Worker | Handles voice calls via LiveKit, runs LLM/STT/TTS pipeline |

**Key Files:**
- `workers/agent-supervisor.ts` - Process supervision
- `workers/livekit-agent.ts` - Voice agent implementation
- `src/agent/prompts/luna-prompt.ts` - Luna AI assistant prompt

### voice-dashboard (Local)

The monitoring dashboard for call center operations.

| Component | Port | Purpose |
|-----------|------|---------|
| Dashboard API | 4000 | GraphQL API for frontend (queries Redis, S3, MongoDB) |
| Frontend | 5173 | React dashboard UI (Vite dev server) |

**Key Files:**
- `server/` - GraphQL API server
- `src/` - React frontend

## Starting the Infrastructure

### 1. Verify EC2 Services
```bash
# Check if EC2 services are reachable
redis-cli -h 54.198.5.168 ping
curl http://54.198.5.168:9000/minio/health/live
```

### 2. Start Agent Supervisor
```bash
cd conversational-infra
pnpm agent:supervised:dev
```

### 3. Start Dashboard API
```bash
cd voice-dashboard/server
pnpm dev
# Or: node dist/index.js
```

### 4. Start Frontend
```bash
cd voice-dashboard
pnpm dev
```

## Environment Configuration

### conversational-infra/.env
```env
LIVEKIT_URL=ws://54.198.5.168:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret-that-is-at-least-32-characters-long
REDIS_URL=redis://54.198.5.168:6379
MONGODB_URL=mongodb://54.198.5.168:27017/clinicamind
S3_ENDPOINT=http://54.198.5.168:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings
```

### voice-dashboard/server/.env
```env
PORT=4000
REDIS_URL=redis://54.198.5.168:6379
S3_ENDPOINT=http://54.198.5.168:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings
LIVEKIT_URL=ws://54.198.5.168:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret-that-is-at-least-32-characters-long
CORS_ORIGIN=http://localhost:5173
```

## Data Flow

### Inbound Call Flow
```
1. Phone call → LiveKit SIP → LiveKit Server (EC2)
2. LiveKit Server → Agent Worker (local)
3. Agent Worker:
   - Audio → Krisp (noise cancellation) → Deepgram STT
   - Transcript → Claude LLM → Response
   - Response → Cartesia TTS → Audio
4. Call state saved to Redis (EC2)
5. Call ended → Recording saved to MinIO (EC2)
6. Call record saved to MongoDB (EC2)
```

### Dashboard Data Flow
```
1. Frontend → GraphQL Query → Dashboard API (localhost:4000)
2. Dashboard API:
   - Active calls → Redis
   - Historical calls → MongoDB + S3
   - Audio playback → Signed S3 URLs
3. Live updates via polling (every 5 seconds)
```

## Known Issues / Tech Debt

1. **Diarization**: Deepgram Flux removed streaming diarization. Speaker identification relies on initial detection. See `PLAN-pyannote-diarization.md` for the solution plan.

2. **VAD Sensitivity**: Background TV audio can trigger false interruptions. Current mitigations:
   - High VAD threshold (0.85)
   - MultilingualModel turn detector (context-aware)
   - Conservative endpointing delays (1.0s minimum)

## Troubleshooting

### Agent Not Starting
Check supervisor logs:
```bash
tail -f /tmp/agent-supervisor.log
```

### Dashboard Not Loading
1. Check API is running: `curl http://localhost:4000/`
2. Check Redis connection: `redis-cli -h 54.198.5.168 ping`
3. Check browser console for CORS errors

### Call Quality Issues
1. Check Krisp noise cancellation is enabled (default: on)
2. Review turn detection settings in `workers/livekit-agent.ts`
3. Check Langfuse traces for latency breakdown

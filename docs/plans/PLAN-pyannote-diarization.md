# Pyannote Speaker Diarization Integration Plan

> **Status:** Phase 2 Implemented
> **Created:** 2026-02-01
> **Last Updated:** 2026-02-05

## Problem Statement

- Deepgram Flux removed streaming diarization, breaking current `DiarizedSTT` implementation
- Speaker identification data is not being saved consistently to MongoDB
- Voice embeddings use placeholder implementation (not functional for cross-call ID)
- Real-time speaker tracking is important for the product experience

## Solution: Dual-Mode Diarization

### Approach

1. **Real-Time (during call):** DIART streaming diarization via WebSocket
2. **Post-Call:** Pyannote batch processing for accurate final transcripts + embeddings
3. **Cross-Call:** Voice profile matching using 512-dim embeddings

### Why This Approach?

- **DIART** provides real-time speaker labels during calls (500ms-2s latency)
- **Pyannote batch** provides highly accurate final diarization for transcripts
- **Embeddings** enable cross-call speaker identification ("returning caller")

---

## Deployment Options

### Option A: pyannote.ai Cloud API (Recommended for Starting)

| Aspect | Details |
|--------|---------|
| **Setup** | API key only, no infrastructure |
| **Cost** | Usage-based pricing |
| **Latency** | Async (webhook-based) |
| **Features** | Diarization + embeddings |
| **Real-time** | Not available (post-call only) |

**Best for:** Quick start, low volume, no DevOps overhead

### Option B: Self-Hosted GPU

| Aspect | Details |
|--------|---------|
| **Hardware** | NVIDIA T4 (g4dn.xlarge) or RTX 4060+ |
| **VRAM** | 8GB minimum |
| **Performance** | 1hr audio in ~1.5 min (2.5% RTF) |
| **Cost** | ~$0.50/hr (g4dn.xlarge on-demand) |
| **Real-time** | DIART: 20ms/chunk latency |

**Best for:** Production workloads, real-time requirements, high volume

### Option C: Self-Hosted CPU

| Aspect | Details |
|--------|---------|
| **Hardware** | 8+ cores, 16GB RAM |
| **Performance** | 1hr audio in 30-60 min (50-100% RTF) |
| **Cost** | ~$0.10/hr (c6i.2xlarge) |
| **Real-time** | DIART: 38ms/chunk latency (marginal) |

**Best for:** Low volume, cost-sensitive, post-call only

---

## Hardware Requirements Comparison

### For DIART Real-Time Streaming

| Component | CPU (AMD Ryzen 9) | GPU (RTX 4060) |
|-----------|-------------------|----------------|
| Segmentation | 11-12ms | 8ms |
| Embedding | 26ms | 12ms |
| **Total per chunk** | **~38ms** | **~20ms** |
| Concurrent calls | 1-2 | 5-10 |

**Minimum for real-time:** GPU recommended for multiple concurrent calls

### For Pyannote Batch Processing

| Hardware | 1hr Audio Processing Time | Concurrent Jobs |
|----------|---------------------------|-----------------|
| CPU only (8 cores) | 30-60 minutes | 1-2 |
| NVIDIA T4 (16GB) | 1.5 minutes | 5-10 |
| NVIDIA A10G (24GB) | 1 minute | 10-20 |

---

## Architecture

### Full Architecture (Self-Hosted with DIART)

```
Real-Time (during call):
┌─────────────────────────────────────────────────────────────────┐
│  LiveKit Room                                                    │
│       ↓                                                          │
│  Audio Frames (16kHz PCM)                                        │
│       ↓                                                          │
│  ┌─────────────┐    ┌─────────────────────────────────────────┐ │
│  │ Deepgram    │    │ DIART Service (WebSocket)               │ │
│  │ Flux (STT)  │    │ - Rolling 5s buffer, 500ms shifts       │ │
│  │             │    │ - Speaker segmentation                   │ │
│  │             │    │ - Real-time labels: SPEAKER_00, 01...   │ │
│  └─────────────┘    └─────────────────────────────────────────┘ │
│       ↓                              ↓                           │
│   Transcript              Speaker labels per segment             │
│       ↓                              ↓                           │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │ Merge: transcript + speaker labels → Redis + conversation   ││
│  └─────────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────┘
                              ↓
                      Call Ends → LiveKit Egress
                              ↓
                      S3 (OGG recording)
                              ↓
Post-Call Processing:
┌─────────────────────────────────────────────────────────────────┐
│  S3 Event → SQS Queue → PostCallProcessor Worker                │
│                              ↓                                   │
│              Pyannote Batch Service (or pyannote.ai API)         │
│              ├── Full diarization (more accurate)                │
│              └── Speaker embeddings (512-dim)                    │
│                              ↓                                   │
│              Align with STT transcript                           │
│              Match embeddings to VoiceProfiles                   │
│                              ↓                                   │
│              MongoDB: Update call.transcript                     │
│              with final speakerId, labels, profileId             │
└─────────────────────────────────────────────────────────────────┘
```

### Simplified Architecture (Cloud API, Post-Call Only)

```
Real-Time (during call):
┌─────────────────────────────────────────────────────────────────┐
│  LiveKit → Deepgram Flux (STT only) → LLM → TTS → LiveKit      │
│                                                                  │
│  Simple Heuristics:                                              │
│  - Speaker 0 = Primary caller (owns phone number)                │
│  - Speaker 1+ = Other voices (labeled "Speaker 2", etc.)         │
└─────────────────────────────────────────────────────────────────┘
                              ↓
                      Call Ends → S3 Recording
                              ↓
Post-Call: pyannote.ai Cloud API → MongoDB Update
```

---

## DIART Real-Time Integration

### DIART Service Setup

**Location:** `services/diart-server/`

```
services/diart-server/
├── server.py              # WebSocket server
├── config.py              # Model configuration
├── requirements.txt
├── Dockerfile
└── docker-compose.yml
```

### WebSocket Server

```python
# server.py
from diart import OnlineSpeakerDiarization
from diart.sources import WebSocketAudioSource
from diart.sinks import WebSocketSink

config = OnlineSpeakerDiarization.Config(
    step=0.5,           # 500ms chunks
    latency=2.0,        # 2s latency (configurable)
    tau_active=0.5,     # Speech threshold
    rho_update=0.3,     # Embedding update threshold
    delta_new=1.0,      # New speaker threshold
)

pipeline = OnlineSpeakerDiarization(config)

# WebSocket endpoint: ws://localhost:7007
# Input: 16kHz mono PCM audio chunks
# Output: {"speaker": "SPEAKER_00", "start": 0.0, "end": 0.5}
```

### Node.js Client

**New File:** `src/services/diart.client.ts`

```typescript
import WebSocket from 'ws';

interface DiartConfig {
  url: string;  // ws://diart-server:7007
  onSpeakerSegment: (segment: SpeakerSegment) => void;
  onError: (error: Error) => void;
}

interface SpeakerSegment {
  speaker: string;  // SPEAKER_00, SPEAKER_01, etc.
  start: number;
  end: number;
  confidence?: number;
}

class DiartClient {
  private ws: WebSocket | null = null;

  async connect(): Promise<void>;
  sendAudio(samples: Int16Array): void;
  disconnect(): void;
}
```

### Integration with LiveKit Agent

**File:** `workers/livekit-agent.ts`

```typescript
// Initialize DIART client if enabled
let diartClient: DiartClient | null = null;
const speakerSegments: SpeakerSegment[] = [];

if (config.diart.enabled) {
  diartClient = new DiartClient({
    url: config.diart.url,
    onSpeakerSegment: (segment) => {
      speakerSegments.push(segment);
      // Update current speaker for conversation tracking
      currentSpeakerId = parseSpeakerId(segment.speaker);
      currentSpeakerLabel = getSpeakerLabel(currentSpeakerId);
    },
    onError: (error) => {
      logger.warn({ error }, 'DIART connection error');
    },
  });
  await diartClient.connect();
}

// Forward audio frames to DIART
audioTrack.on('audioFrame', (frame) => {
  if (diartClient) {
    diartClient.sendAudio(frame.data as Int16Array);
  }
});
```

---

## Pyannote Batch Service

### Self-Hosted Service

**Location:** `services/pyannote-batch/`

```
services/pyannote-batch/
├── app/
│   ├── main.py              # FastAPI application
│   ├── diarization.py       # Pyannote pipeline wrapper
│   ├── embedding.py         # Speaker embedding extraction
│   └── models.py            # Pydantic schemas
├── Dockerfile
├── Dockerfile.gpu           # GPU-enabled version
├── requirements.txt
└── docker-compose.yml
```

### FastAPI Endpoints

```python
# POST /diarize
@app.post("/diarize")
async def diarize(request: DiarizeRequest) -> DiarizeResponse:
    """
    Process audio file for speaker diarization.

    Input:
      - url: S3 signed URL or file path
      - num_speakers: Optional, auto-detect if null
      - extract_embeddings: bool, include 512-dim embeddings

    Output:
      - segments: [{start, end, speaker}]
      - embeddings: {speaker: [512 floats]}
    """

# POST /embed
@app.post("/embed")
async def extract_embedding(audio: UploadFile) -> EmbeddingResponse:
    """
    Extract speaker embedding from audio segment.
    Returns 512-dim vector.
    """

# GET /health
@app.get("/health")
async def health() -> HealthResponse:
    """Check model loading status and GPU availability."""
```

### Docker Compose (GPU)

```yaml
version: '3.8'
services:
  pyannote-batch:
    build:
      context: .
      dockerfile: Dockerfile.gpu
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
    environment:
      - HF_TOKEN=${HF_TOKEN}
      - CUDA_VISIBLE_DEVICES=0
    ports:
      - "8000:8000"
    volumes:
      - ./models:/app/models  # Cache models locally
```

### Docker Compose (CPU)

```yaml
version: '3.8'
services:
  pyannote-batch:
    build:
      context: .
      dockerfile: Dockerfile
    environment:
      - HF_TOKEN=${HF_TOKEN}
    ports:
      - "8000:8000"
    volumes:
      - ./models:/app/models
    deploy:
      resources:
        limits:
          cpus: '8'
          memory: 16G
```

---

## Implementation Phases

### Phase 1: Remove Broken Diarization (Cleanup) - DONE

Completed in commit `14cd308`. Removed DiarizedSTT and all parallel Deepgram diarization code.

### Phase 2: Post-Call Processing - DONE

Implemented unified pyannote client supporting both cloud API and self-hosted modes.
Fire-and-forget diarization triggered from agent shutdown callback after call is persisted.

**New Files:**
- `src/services/pyannote.client.ts` - Unified client (cloud + self-hosted)
- `src/services/post-call-diarization.service.ts` - Orchestration service
- `services/pyannote-server/` - Self-hosted FastAPI server with Docker support
- `docs/PYANNOTE-DIARIZATION.md` - Feature documentation

**Modified Files:**
- `src/config/config.ts` - Added PYANNOTE_API_KEY, PYANNOTE_MODE, PYANNOTE_SELF_HOSTED_URL
- `src/state/redis.client.ts` - Added 'pyannote' to diarization provider type, added mode field
- `workers/livekit-agent.ts` - Fire-and-forget diarization trigger in shutdown
- `scripts/deploy-agent-to-ec2.sh` - Added PYANNOTE_* env vars

### Phase 3: Real-Time DIART (Optional, for self-hosted)

**New Files:**
- `services/diart-server/` - Python WebSocket server
- `src/services/diart.client.ts` - Node.js WebSocket client

**Modified Files:**
- `workers/livekit-agent.ts` - Add DIART audio forwarding

### Phase 4: Voice Profile Integration

**Modified Files:**
- `src/services/voice-embedding.service.ts` - Use 512-dim pyannote embeddings
- `src/services/speaker-matching.service.ts` - Cosine similarity matching
- `src/db/models/voice-profile.model.ts` - Ensure 512-dim support

---

## Configuration

### Environment Variables

```bash
# Deployment mode
DIARIZATION_MODE=cloud|self-hosted

# pyannote.ai Cloud (if cloud mode)
PYANNOTE_API_KEY=pk_...
PYANNOTE_WEBHOOK_URL=https://api.yourserver.com/webhooks/pyannote

# Self-hosted services (if self-hosted mode)
PYANNOTE_BATCH_URL=http://pyannote-batch:8000
DIART_ENABLED=true
DIART_URL=ws://diart-server:7007
DIART_LATENCY=2.0  # seconds (0.5-5.0)

# Common
PYANNOTE_ENABLED=true
POST_CALL_SQS_QUEUE_URL=https://sqs.region.amazonaws.com/account/post-call-diarization
HF_TOKEN=hf_...  # Hugging Face token for model access
```

### Config Schema

```typescript
// src/config/config.ts
diarization: {
  enabled: z.boolean().default(false),
  mode: z.enum(['cloud', 'self-hosted']).default('cloud'),

  // Cloud mode (pyannote.ai)
  cloud: {
    apiKey: z.string().optional(),
    baseUrl: z.string().url().default('https://api.pyannote.ai'),
    webhookUrl: z.string().url().optional(),
  },

  // Self-hosted mode
  selfHosted: {
    batchUrl: z.string().url().default('http://localhost:8000'),
    diartEnabled: z.boolean().default(false),
    diartUrl: z.string().default('ws://localhost:7007'),
    diartLatency: z.number().min(0.5).max(5.0).default(2.0),
  },
}
```

---

## Files Summary

### New Files

| File | Purpose |
|------|---------|
| `src/services/pyannote-api.client.ts` | pyannote.ai Cloud API client |
| `src/services/pyannote-batch.client.ts` | Self-hosted batch service client |
| `src/services/diart.client.ts` | DIART WebSocket client |
| `src/services/transcript-alignment.service.ts` | Align diarization with STT transcript |
| `workers/post-call-processor.ts` | SQS consumer for post-call jobs |
| `services/diart-server/` | Python DIART WebSocket server |
| `services/pyannote-batch/` | Python pyannote batch service |

### Modified Files

| File | Changes |
|------|---------|
| `workers/livekit-agent.ts` | Remove DiarizedSTT, add DIART client |
| `src/services/voice-embedding.service.ts` | Add PyannoteEmbeddingProvider |
| `src/services/speaker-matching.service.ts` | Update for 512-dim embeddings |
| `src/db/call.service.ts` | Add `updateTranscriptWithDiarization()` |
| `src/config/config.ts` | Add diarization config section |

### Files to Delete

| File | Reason |
|------|--------|
| `src/stt/diarized-stt.ts` | Replaced by DIART + pyannote |

---

## Cost Comparison

### pyannote.ai Cloud

| Tier | Price | Included | Overage |
|------|-------|----------|---------|
| Free | $0 | 1hr/month | N/A |
| Pro | $99/mo | 50hrs/month | $2/hr |
| Enterprise | Custom | Custom | Custom |

### Self-Hosted AWS

| Instance | Hourly Cost | Calls/Hour (est.) | Cost/Call |
|----------|-------------|-------------------|-----------|
| g4dn.xlarge (GPU) | $0.526 | 40 (1.5min each) | ~$0.013 |
| c6i.2xlarge (CPU) | $0.340 | 1-2 | ~$0.17-0.34 |

**Break-even:** ~190 calls/month for GPU vs pyannote.ai Pro

---

## Verification Plan

### 1. Unit Tests

- [ ] `transcript-alignment.service.ts` - Test alignment logic
- [ ] `diart.client.ts` - WebSocket connection handling
- [ ] `speaker-matching.service.ts` - 512-dim embedding comparison

### 2. Integration Tests

- [ ] DIART: Audio stream → speaker labels
- [ ] Pyannote batch: Recording → diarization + embeddings
- [ ] End-to-end: Call → DIART (real-time) → S3 → pyannote (batch) → MongoDB

### 3. Performance Tests

- [ ] DIART latency under load (multiple concurrent calls)
- [ ] Pyannote batch throughput (calls processed per hour)
- [ ] GPU memory usage with concurrent jobs

### 4. Accuracy Validation

- [ ] Compare DIART real-time vs pyannote batch for same recordings
- [ ] Measure DER (Diarization Error Rate) against manual labels
- [ ] Test cross-call speaker identification accuracy

---

## Rollout Plan

### Stage 1: Post-Call Only (Cloud API)
1. Deploy pyannote.ai integration
2. Enable for test calls
3. Validate accuracy

### Stage 2: Self-Hosted Batch
1. Deploy pyannote batch service (GPU)
2. Switch from cloud to self-hosted
3. Monitor performance and costs

### Stage 3: Real-Time DIART
1. Deploy DIART WebSocket server
2. Integrate with LiveKit agent
3. Enable real-time speaker labels

### Stage 4: Full Production
1. Enable for all calls
2. Remove old DiarizedSTT code
3. Monitor and optimize

---

## Research Notes

### DIART Details

- **GitHub:** https://github.com/juanmc2005/diart
- **Architecture:** Rolling buffer (5s chunks, 500ms shifts) + incremental clustering
- **Models:** pyannote/segmentation-3.0 + pyannote/embedding
- **Latency:** Configurable 500ms to 5s
- **Output:** WebSocket stream of speaker segments

### Pyannote Models

| Model | Purpose | Size |
|-------|---------|------|
| `pyannote/speaker-diarization-3.1` | Full pipeline | ~300MB |
| `pyannote/segmentation-3.0` | VAD + segmentation | ~20MB |
| `pyannote/embedding` | 512-dim speaker vectors | ~80MB |

**Note:** Models require Hugging Face token and license acceptance.

### Audio Format Compatibility

- **Current system:** 16kHz, 16-bit PCM, mono (Int16Array)
- **Pyannote/DIART:** 16kHz mono (automatic resampling supported)
- **Recordings:** OGG Vorbis (supported by torchaudio)

All formats are compatible - no conversion needed.

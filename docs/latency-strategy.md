# Latency Optimization Strategy

## Target: Sub-500ms End-to-End Latency

The goal is to achieve conversational response times under 500ms from when the user stops speaking to when the agent begins responding. This creates a natural, human-like conversation flow.

---

## Current Performance

```mermaid
gantt
    title Actual End-to-End Latency (~450ms)
    dateFormat X
    axisFormat %L ms

    section Input
    Audio + Krisp NC    :0, 50

    section STT
    Network to Deepgram :50, 75
    Deepgram Nova-3     :75, 150

    section LLM
    Network to Groq     :150, 170
    Groq TTFB           :170, 350

    section TTS
    Cartesia TTFB       :350, 420

    section Output
    Buffer + Network    :420, 450
```

| Component | Measured | Target | Notes |
|-----------|----------|--------|-------|
| Krisp Noise Cancellation | ~20ms | <50ms | Background voice removal |
| Deepgram Nova-3 Medical | ~0ms* | <200ms | Streaming - transcripts arrive in real-time |
| Groq Llama 3.3 70B TTFB | ~160-220ms | <300ms | Time to first token |
| Cartesia Sonic TTFB | ~150-200ms | <200ms | Time to first audio byte |
| **Total E2E** | **~400-500ms** | <500ms | User speech end to agent audio start |

*STT latency is effectively 0ms due to streaming - transcripts arrive as the user speaks.

---

## Architecture for Low Latency

```mermaid
flowchart LR
    subgraph input["Input Pipeline"]
        RTP["RTP Audio<br/>(μ-law 8kHz)"]
        Krisp["Krisp NC<br/>~20ms"]
        VAD["Silero VAD<br/>Voice Detection"]
        Buffer["Audio Buffer"]
    end

    subgraph stt["STT (Streaming)"]
        DG["Deepgram<br/>Nova-3 Medical"]
        Interim["Interim Results"]
        Final["Final Transcript"]
    end

    subgraph llm["LLM (Streaming)"]
        Groq["Groq<br/>Llama 3.3 70B"]
        Tokens["Token Stream"]
    end

    subgraph tts["TTS (Streaming)"]
        Cartesia["Cartesia Sonic"]
        Audio["Audio Stream"]
    end

    RTP --> Krisp --> VAD --> Buffer --> DG
    DG --> Interim --> Final --> Groq
    Groq --> Tokens --> Cartesia
    Cartesia --> Audio
```

---

## Optimization Techniques

### 1. Full Streaming Pipeline

Every component streams data to the next without waiting for completion:

```mermaid
sequenceDiagram
    participant User
    participant VAD
    participant STT
    participant LLM
    participant TTS
    participant Speaker

    User->>VAD: Speaking...
    VAD->>STT: Audio chunks
    STT->>STT: Transcribing...
    STT-->>LLM: Interim: "I need to"
    STT-->>LLM: Interim: "I need to reschedule"
    User->>VAD: Stops speaking
    VAD->>STT: End of speech
    STT->>LLM: Final: "I need to reschedule my appointment"
    LLM->>TTS: "I'd be"
    TTS->>Speaker: Audio chunk 1
    LLM->>TTS: " happy to"
    TTS->>Speaker: Audio chunk 2
    LLM->>TTS: " help..."
    TTS->>Speaker: Audio chunk 3
```

### 2. Preemptive Generation

The agent starts generating responses before the user finishes speaking:

```typescript
// LiveKit Agents SDK configuration
voiceOptions: {
  preemptiveGeneration: true,  // Start LLM on interim transcripts
}
```

When confidence is high on interim transcripts, LLM inference begins early.

### 3. VAD Configuration

Silero VAD is tuned for natural turn-taking:

```typescript
// Tuned for natural conversation
const VAD_CONFIG = {
  minSpeechDurationMs: 250,    // Minimum speech to trigger
  endpointingDelay: 200,       // Silence before end-of-speech (Deepgram handles this)
  threshold: 0.5,              // Energy threshold
};
```

### 4. Krisp Noise Cancellation

Background voice cancellation removes:
- TV/radio in background
- Other conversations
- Environmental noise

```typescript
import { TelephonyBackgroundVoiceCancellation } from '@livekit/noise-cancellation-node';

await session.start({
  agent: assistant,
  room: ctx.room,
  inputOptions: {
    noiseCancellation: TelephonyBackgroundVoiceCancellation(),
  },
});
```

### 5. Model Selection for Speed

| Component | Model | Why |
|-----------|-------|-----|
| STT | Deepgram Nova-3 Medical | Fastest medical-grade STT, streaming |
| LLM | Groq Llama 3.3 70B | ~200ms TTFB via Groq's inference hardware |
| TTS | Cartesia Sonic | Lowest latency TTS, ~160ms TTFB |

---

## Latency Budget Breakdown

```mermaid
pie title Latency Budget (450ms total)
    "Krisp NC" : 20
    "VAD Processing" : 30
    "Network (STT)" : 25
    "Network (LLM)" : 20
    "Groq TTFB" : 180
    "Network (TTS)" : 15
    "Cartesia TTFB" : 160
```

---

## Monitoring & Metrics

### Key Metrics

```typescript
// Metrics collected by LiveKit Agents SDK
voice_stt_latency_ms{provider="deepgram"}     // STT processing time
voice_llm_ttfb_ms{model="llama-3.3-70b"}      // LLM time to first token
voice_tts_ttfb_ms{provider="cartesia"}        // TTS time to first byte
voice_e2e_latency_ms                          // End-to-end latency
voice_eou_delay_ms                            // End of utterance delay
```

### Sample Agent Logs

```
[INFO] EOU metrics
    endOfUtteranceDelayMs: 602
    transcriptionDelayMs: 582

[INFO] LLM metrics
    ttftMs: 498
    inputTokens: 2403
    outputTokens: 19
    tokensPerSecond: 35.65

[INFO] TTS metrics
    ttfbMs: 224
    audioDurationMs: 1400
```

### Alerting Thresholds

| Metric | Warning | Critical |
|--------|---------|----------|
| P50 E2E Latency | > 500ms | > 700ms |
| P95 E2E Latency | > 700ms | > 1000ms |
| LLM TTFB | > 300ms | > 500ms |
| TTS TTFB | > 200ms | > 300ms |

---

## Interruption Handling

Natural conversations include interruptions. The system handles barge-in:

```mermaid
stateDiagram-v2
    [*] --> Listening
    Listening --> Processing: End of speech
    Processing --> Speaking: Response ready
    Speaking --> Listening: Response complete
    Speaking --> Interrupted: User speaks
    Interrupted --> Processing: Process new input
```

**Interruption Flow:**
1. User starts speaking while agent is talking
2. VAD detects speech > 300ms
3. Agent stops speaking immediately
4. New user input is processed
5. Agent responds to the interruption

---

## Network Optimization

### Regional Endpoints

All services use the closest regional endpoints:

| Service | Region | Latency |
|---------|--------|---------|
| Deepgram | us-east-1 | ~20ms |
| Groq | us-west | ~20ms |
| Cartesia | us-east | ~15ms |

### Connection Pooling

```typescript
// Persistent WebSocket connections
const stt = new deepgram.STT({
  // Connection reused across utterances
  keepAlive: true,
});

const tts = new cartesia.TTS({
  // WebSocket connection maintained
  streamingMode: 'websocket',
});
```

---

## Known Limitations

### 1. First Response Latency
- Initial turn may be 50-100ms slower due to connection warmup
- Mitigation: Pre-warm connections during room join

### 2. Long Responses
- Longer LLM outputs increase total response time
- Agent is configured to keep responses concise (1-2 sentences)

### 3. Complex Intent Detection
- Multi-turn clarification adds latency
- System prompts are optimized for quick intent recognition

### 4. Network Variability
- Public internet adds jitter
- TURN relay may add 20-50ms for external clients

---

## Performance Comparison

| Configuration | E2E Latency | Notes |
|--------------|-------------|-------|
| Current (Groq + Cartesia) | ~450ms | Production config |
| Claude + Cartesia | ~600ms | Better reasoning, slower |
| GPT-4 + ElevenLabs | ~900ms | Baseline comparison |
| On-premise (local LLM) | ~300ms | Requires GPU infrastructure |

---

## Future Optimizations

1. **Edge Deployment**: Run agent closer to user for lower network latency
2. **Model Caching**: Cache common response patterns
3. **Speculative Execution**: Pre-generate likely responses
4. **Dedicated Inference**: Reserved Groq capacity for consistent TTFB

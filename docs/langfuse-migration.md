# Langfuse Migration Plan

## Overview

This document outlines the migration from [Weave (Weights & Biases)](https://docs.wandb.ai/weave/) to [Langfuse](https://langfuse.com/) for voice AI observability in the conversational-infra system.

## Current Agent Stack

```
┌─────────────────────────────────────────────────────────────┐
│                   Voice Agent Architecture                   │
├─────────────────────────────────────────────────────────────┤
│  Twilio SIP ──► LiveKit Server ──► LiveKit Agents (Node.js) │
│                                           │                  │
│                     ┌─────────────────────┴───────────────┐ │
│                     │         VoicePipelineAgent          │ │
│                     │  ┌─────────────────────────────┐    │ │
│                     │  │ STT: Deepgram Nova-3 Medical│    │ │
│                     │  │ VAD: Silero                  │    │ │
│                     │  │ Noise: Krisp                 │    │ │
│                     │  └─────────────────────────────┘    │ │
│                     │  ┌─────────────────────────────┐    │ │
│                     │  │ LLM Adapter Layer           │    │ │
│                     │  │  ├─ GroqLLMAdapter (fast)   │    │ │
│                     │  │  └─ MastraLLMAdapter(Claude)│    │ │
│                     │  └─────────────────────────────┘    │ │
│                     │  ┌─────────────────────────────┐    │ │
│                     │  │ TTS: Cartesia Sonic         │    │ │
│                     │  └─────────────────────────────┘    │ │
│                     └─────────────────────────────────────┘ │
│                                           │                  │
│                     ┌─────────────────────┴───────────────┐ │
│                     │    Observability (Current: Weave)   │ │
│                     │    CallTracer → TurnTracer → W&B    │ │
│                     └─────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

### Component Details

| Component | Technology | Purpose |
|-----------|------------|---------|
| LiveKit Agents | `@livekit/agents` | Real-time voice pipeline |
| STT | Deepgram Nova-3 Medical | Speech-to-text (streaming) |
| VAD | Silero | Voice activity detection |
| LLM (Fast) | Groq (Llama 3.3 70B) | Quick responses (~200ms TTFT) |
| LLM (Complex) | Claude Haiku | Tool calling, complex reasoning |
| TTS | Cartesia Sonic | Text-to-speech (streaming) |
| Tracing | Weave (W&B) | Observability (being replaced) |

## Why Langfuse?

### Current Pain Points with Weave

1. **Blocking calls** - Weave tracing has caused call connection delays, requiring try-catch wrappers
2. **Limited voice AI focus** - Weave is general-purpose ML observability, not optimized for real-time voice
3. **No native LiveKit integration** - We built custom tracing from scratch
4. **Cost scaling** - W&B pricing can escalate with high trace volumes

### Langfuse Advantages

1. **Native LiveKit Agents integration** via OpenTelemetry
2. **Voice AI-specific features** - TTFB tracking, turn-based tracing, streaming support
3. **Self-hosting option** - MIT licensed, no vendor lock-in, HIPAA-friendly
4. **Purpose-built for LLM apps** - Better data model for conversations
5. **Cost effective** - Free self-hosted, or $199/mo cloud with generous limits

## Architecture Comparison

### Current Weave Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Voice Call                              │
├─────────────────────────────────────────────────────────────┤
│  CallTracer.start()                                          │
│    └── call_started                                          │
│                                                              │
│  Turn 1 (TurnTracer)                                         │
│    ├── stt_response (STT metrics)                            │
│    ├── eou_metrics (end-of-utterance)                        │
│    ├── llm_response (LLM TTFT, tokens)                       │
│    └── tts_response (TTS TTFB)                               │
│                                                              │
│  Turn 2 (TurnTracer)                                         │
│    ├── stt_response                                          │
│    ├── llm_response                                          │
│    └── tts_response                                          │
│                                                              │
│  CallTracer.end()                                            │
│    └── call_ended (summary metrics)                          │
└─────────────────────────────────────────────────────────────┘
```

### Proposed Langfuse Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Session (Call ID)                         │
├─────────────────────────────────────────────────────────────┤
│  Trace: voice_call                                           │
│    ├── Span: call_setup                                      │
│    │     └── metadata: callerPhone, appointmentInfo          │
│    │                                                         │
│    ├── Span: turn_1                                          │
│    │     ├── Generation: stt (input: audio, output: text)    │
│    │     │     └── metrics: duration_ms, provider            │
│    │     ├── Generation: llm (input: prompt, output: response)│
│    │     │     └── metrics: ttft_ms, tokens, model           │
│    │     └── Generation: tts (input: text, output: audio)    │
│    │           └── metrics: ttfb_ms, chars, voice_id         │
│    │                                                         │
│    ├── Span: turn_2                                          │
│    │     ├── Generation: stt                                 │
│    │     ├── Generation: llm                                 │
│    │     └── Generation: tts                                 │
│    │                                                         │
│    └── Span: call_end                                        │
│          └── metadata: outcome, duration, summary            │
└─────────────────────────────────────────────────────────────┘
```

## Langfuse Data Model Mapping

| Weave Concept | Langfuse Concept | Notes |
|--------------|------------------|-------|
| `withAttributes({ callId })` | `Session` | Groups all traces for one call |
| `call_started` op | `Trace` | Top-level trace for the call |
| `TurnTracer` | `Span` | Nested span within trace |
| `llm_response` op | `Generation` (type: llm) | Captures prompt, completion, tokens |
| `tts_response` op | `Generation` (type: generation) | Custom generation for TTS |
| `stt_response` op | `Span` | STT as a span with metrics |
| `eou_metrics` op | `Span` with metadata | End-of-utterance timing |

## Key Metrics to Track

### Voice AI Latency Metrics

| Metric | Description | Langfuse Field |
|--------|-------------|----------------|
| STT Duration | Time to transcribe audio | `span.duration` |
| LLM TTFT | Time to first token from LLM | `generation.completion_start_time - start_time` |
| LLM Total | Total LLM response time | `generation.duration` |
| TTS TTFB | Time to first audio byte | `span.metadata.ttfb_ms` |
| E2E Latency | User speech end → Agent speech start | Computed from spans |

### Token & Cost Tracking

| Metric | Description | Langfuse Field |
|--------|-------------|----------------|
| Prompt Tokens | LLM input tokens | `generation.usage.prompt_tokens` |
| Completion Tokens | LLM output tokens | `generation.usage.completion_tokens` |
| TTS Characters | Characters sent to TTS | `span.metadata.char_count` |
| Model | LLM model used | `generation.model` |

### Conversation Metrics

| Metric | Description | Langfuse Field |
|--------|-------------|----------------|
| Turn Count | Number of conversation turns | Count of turn spans |
| Call Duration | Total call length | `trace.duration` |
| Outcome | Call result (confirmed, etc) | `trace.metadata.outcome` |
| Phase | Conversation state | `span.metadata.phase` |

## Implementation Options

### Option 0: Adopt Mastra Framework (Most Integrated)

The [Mastra framework](https://mastra.ai/) provides native Langfuse integration via `@mastra/langfuse`. This would mean refactoring our LLM adapter layer to use Mastra's agent/workflow primitives.

**Pros:**
- Native Langfuse integration out of the box
- Built-in workflow orchestration (graph-based state machines)
- 40+ LLM provider support via unified interface
- Memory, RAG, and agent network primitives
- Prompt management integration with Langfuse

**Cons:**
- Significant refactoring required
- New dependency and learning curve
- May conflict with LiveKit Agents patterns

**Installation:**
```bash
pnpm add @mastra/core @mastra/langfuse
```

**Configuration:**
```typescript
import { Mastra } from "@mastra/core";
import { LangfuseExporter } from "@mastra/langfuse";

const mastra = new Mastra({
  observability: {
    configs: {
      langfuse: {
        serviceName: "voice-agent",
        exporters: [
          new LangfuseExporter({
            publicKey: process.env.LANGFUSE_PUBLIC_KEY,
            secretKey: process.env.LANGFUSE_SECRET_KEY,
            baseUrl: "https://cloud.langfuse.com",
            realtime: true, // Immediate trace visibility
          }),
        ],
      },
    },
  },
});
```

**Agent with Langfuse Prompt Management:**
```typescript
import { withLangfusePrompt } from "@mastra/langfuse";

const voiceAgent = mastra.agent({
  name: "luna-voice-agent",
  model: "claude-3-5-haiku-20241022",
  tracingOptions: {
    langfuseOptions: withLangfusePrompt({
      name: "luna-system-prompt",
      version: 1,
    }),
  },
  tools: [confirmAppointment, rescheduleAppointment, endCall],
});
```

**LangfuseExporter Methods:**
- `exportTracingEvent()` - Send individual events
- `export()` - Batch process spans
- `flush()` - Force send buffered data (important for serverless/short-lived)
- `shutdown()` - Clean shutdown

**When to Choose Mastra:**
- If you want full orchestration framework with native observability
- If you're building complex multi-step agent workflows
- If you want unified prompt management across Langfuse

### Option 1: OpenTelemetry (Recommended for Current Stack)

LiveKit Agents has built-in OpenTelemetry support, and Langfuse provides an OTLP endpoint.

**Pros:**
- Industry standard, portable
- Automatic instrumentation from LiveKit
- Works with other observability tools (Datadog, etc.)

**Cons:**
- Less control over trace structure
- May need custom spans for voice-specific metrics

```typescript
// Setup OpenTelemetry with Langfuse endpoint
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

const exporter = new OTLPTraceExporter({
  url: 'https://cloud.langfuse.com/api/public/otel/v1/traces',
  headers: {
    Authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}`,
  },
});
```

### Option 2: Langfuse SDK (More Control)

Use the Langfuse TypeScript SDK directly for fine-grained control.

**Pros:**
- Full control over trace structure
- Direct access to all Langfuse features
- Easier to map our existing CallTracer pattern

**Cons:**
- More code to maintain
- Not using LiveKit's built-in telemetry

```typescript
import Langfuse from 'langfuse';

const langfuse = new Langfuse({
  publicKey: process.env.LANGFUSE_PUBLIC_KEY,
  secretKey: process.env.LANGFUSE_SECRET_KEY,
});

// Create trace for call
const trace = langfuse.trace({
  name: 'voice_call',
  sessionId: callId,
  metadata: { callerPhone, appointmentInfo },
});

// Create span for turn
const turn = trace.span({
  name: 'turn_1',
  metadata: { phase: 'greeting' },
});

// Log LLM generation
turn.generation({
  name: 'llm',
  model: 'qwen/qwen3-32b',
  input: messages,
  output: response,
  usage: { promptTokens, completionTokens },
  completionStartTime: ttftTimestamp,
});
```

### Option 3: Hybrid Approach (Best of Both)

Use OpenTelemetry for automatic LiveKit instrumentation, plus Langfuse SDK for custom voice metrics.

```typescript
// OpenTelemetry for automatic spans
setupOtelWithLangfuse();

// Langfuse SDK for custom voice metrics
const trace = langfuse.trace({ sessionId: callId });
trace.score({ name: 'latency_e2e_ms', value: e2eLatency });
```

## Migration Steps

### Phase 1: Setup & Parallel Running (Week 1)

1. **Create Langfuse project**
   - Sign up at cloud.langfuse.com (or self-host)
   - Create project for voice-agent
   - Get API keys

2. **Add Langfuse SDK**
   ```bash
   pnpm add langfuse
   ```

3. **Create langfuse.ts module**
   - Mirror the CallTracer API
   - Support both Weave and Langfuse simultaneously

4. **Environment variables**
   ```env
   LANGFUSE_PUBLIC_KEY=pk-lf-...
   LANGFUSE_SECRET_KEY=sk-lf-...
   LANGFUSE_BASE_URL=https://cloud.langfuse.com
   TRACING_PROVIDER=langfuse  # or 'weave' or 'both'
   ```

### Phase 2: Integration & Testing (Week 2)

1. **Update livekit-agent.ts**
   - Replace Weave CallTracer with Langfuse tracer
   - Map all existing metrics to Langfuse format

2. **Verify data in Langfuse UI**
   - Check trace hierarchy
   - Verify TTFB/latency metrics
   - Confirm token tracking

3. **Dashboard integration**
   - Add Langfuse trace links to call detail page
   - Consider embedding Langfuse charts

### Phase 3: Cleanup & Optimization (Week 3)

1. **Remove Weave dependency**
   ```bash
   pnpm remove weave
   ```

2. **Remove WANDB env vars**
   - Clean up .env files
   - Update deployment configs

3. **Add Langfuse-specific features**
   - Prompt management
   - Evaluation scores
   - Custom dashboards

## Self-Hosting Consideration

For HIPAA compliance and cost control at scale, consider self-hosting Langfuse:

### Docker Compose (Development)

```yaml
version: '3.8'
services:
  langfuse:
    image: langfuse/langfuse:latest
    ports:
      - "3000:3000"
    environment:
      DATABASE_URL: postgresql://postgres:postgres@db:5432/langfuse
      NEXTAUTH_SECRET: your-secret
      NEXTAUTH_URL: http://localhost:3000
    depends_on:
      - db

  db:
    image: postgres:15
    environment:
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: langfuse
    volumes:
      - langfuse_data:/var/lib/postgresql/data

volumes:
  langfuse_data:
```

### Production (Kubernetes)

For production, deploy on Kubernetes with:
- Managed PostgreSQL (RDS/Cloud SQL)
- Redis for caching
- Load balancer with SSL

## API Comparison

### Initialization

**Weave:**
```typescript
await weave.init('clinicamind/voice-agent');
```

**Langfuse:**
```typescript
const langfuse = new Langfuse({
  publicKey: process.env.LANGFUSE_PUBLIC_KEY,
  secretKey: process.env.LANGFUSE_SECRET_KEY,
});
```

### Creating a Trace

**Weave:**
```typescript
const tracer = createCallTracer({
  callId,
  roomName,
  callerPhone,
  ttsProvider: 'cartesia',
  llmModel: 'qwen/qwen3-32b',
});
await tracer.start();
```

**Langfuse:**
```typescript
const trace = langfuse.trace({
  name: 'voice_call',
  sessionId: callId,
  userId: callerPhone,
  metadata: {
    roomName,
    ttsProvider: 'cartesia',
    llmModel: 'qwen/qwen3-32b',
  },
});
```

### Logging LLM Response

**Weave:**
```typescript
await tracer.bufferLLM({
  ttftMs: 180,
  promptTokens: 500,
  completionTokens: 100,
  tokensPerSecond: 120,
  model: 'qwen/qwen3-32b',
  provider: 'groq',
});
```

**Langfuse:**
```typescript
turn.generation({
  name: 'llm',
  model: 'qwen/qwen3-32b',
  modelParameters: { provider: 'groq' },
  input: { messages },
  output: { content: response },
  usage: {
    promptTokens: 500,
    completionTokens: 100,
  },
  completionStartTime: new Date(startTime + 180), // TTFT
});
```

### Logging TTS Response

**Weave:**
```typescript
tracer.bufferTTS({
  ttfbMs: 150,
  audioDurationMs: 2000,
  provider: 'cartesia',
});
```

**Langfuse:**
```typescript
turn.span({
  name: 'tts',
  metadata: {
    ttfbMs: 150,
    audioDurationMs: 2000,
    provider: 'cartesia',
  },
});
```

### Ending the Trace

**Weave:**
```typescript
await tracer.end({
  turnCount: 5,
  avgLlmTtftMs: 180,
  avgTtsTtfbMs: 150,
  totalPromptTokens: 2500,
  totalCompletionTokens: 500,
  finalPhase: 'confirmed',
});
```

**Langfuse:**
```typescript
trace.update({
  metadata: {
    turnCount: 5,
    avgLlmTtftMs: 180,
    avgTtsTtfbMs: 150,
    outcome: 'confirmed',
  },
});

// Add evaluation score
trace.score({
  name: 'call_success',
  value: 1,
  comment: 'Appointment confirmed',
});

// Flush before shutdown
await langfuse.shutdownAsync();
```

## Langfuse UI Features

### Trace View
- Hierarchical view of call → turns → STT/LLM/TTS
- Timeline visualization
- Latency breakdown

### Analytics Dashboard
- Average TTFT by model
- Token usage trends
- Call duration distribution
- Outcome breakdown

### Prompt Management
- Version control for system prompts
- A/B testing support
- Production deployment

## Resources

- [Langfuse Documentation](https://langfuse.com/docs)
- [LiveKit Agents Integration](https://langfuse.com/integrations/frameworks/livekit)
- [Langfuse TypeScript SDK](https://langfuse.com/docs/sdk/typescript)
- [OpenTelemetry Integration](https://langfuse.com/docs/integrations/opentelemetry)
- [Self-Hosting Guide](https://langfuse.com/self-hosting)
- [Pricing](https://langfuse.com/pricing)

## Decision Points

### 1. Orchestration Layer: Keep Custom vs Adopt Mastra?

| Aspect | Keep Custom Adapters | Adopt Mastra Framework |
|--------|---------------------|------------------------|
| Refactoring effort | Low | High |
| Langfuse integration | Manual (SDK/OTEL) | Native (`@mastra/langfuse`) |
| Prompt management | Build it ourselves | Built-in with Langfuse sync |
| Workflow orchestration | Custom state machine | Graph-based workflows |
| LLM provider switching | Our adapter layer | 40+ providers unified |
| LiveKit compatibility | Known working | Needs validation |
| Memory/RAG | Build it ourselves | Built-in primitives |

**Recommendation:** Start with Option 1 or 2 (keep current stack, add Langfuse). Consider Mastra adoption as a future phase if we need more complex orchestration.

### 2. Cloud vs Self-Hosted Langfuse?

| Aspect | Cloud ($199/mo) | Self-Hosted (Free) |
|--------|-----------------|-------------------|
| Setup time | Minutes | Hours/Days |
| Maintenance | Zero | Ongoing |
| HIPAA | BAA available | Full control |
| Cost at scale | Can grow to $15k+/mo | Fixed infra cost |
| SSO | Included | Configure yourself |
| SOC2/ISO27001 | Included | N/A |

**Recommendation:** Start with Cloud for fast iteration, plan self-hosted migration if costs grow or HIPAA requires it.

### 3. OpenTelemetry vs Langfuse SDK?

| Aspect | OpenTelemetry | Langfuse SDK |
|--------|--------------|--------------|
| LiveKit auto-instrumentation | Yes | No |
| Voice-specific metrics | Limited | Full control |
| Multi-destination (Datadog, etc) | Yes | No |
| Code changes | Minimal | Moderate |
| TTFB tracking | Manual setup | `completionStartTime` |

**Recommendation:** Hybrid approach - OTEL for automatic spans, SDK for custom voice metrics.

### 4. Migration Timeline

| Approach | Duration | Risk | Best For |
|----------|----------|------|----------|
| Aggressive | 1 week | High | Startups, fast iteration |
| Moderate | 2 weeks | Medium | Balanced approach |
| Conservative | 3+ weeks | Low | Production critical systems |

**Recommendation:** 2 weeks with parallel running (Weave + Langfuse) in week 1.

## Next Steps

1. [ ] Create Langfuse Cloud account and project
2. [ ] Implement langfuse.ts mirroring CallTracer API
3. [ ] Add feature flag for tracing provider
4. [ ] Test with real calls in parallel mode
5. [ ] Validate metrics in Langfuse UI
6. [ ] Remove Weave after validation

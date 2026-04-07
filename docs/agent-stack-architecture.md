# Voice Agent Stack Architecture

## Overview

This document outlines the architecture for the ClinicaMind voice agent, combining LiveKit Agents for real-time voice communication with Mastra for LLM orchestration and Langfuse for observability.

## Current State vs Target State

### Current Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     CURRENT STACK                            │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  Twilio SIP ──► LiveKit Server ──► LiveKit Agents (Node.js) │
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │              VoicePipelineAgent                         ││
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐     ││
│  │  │   Deepgram  │  │   Custom    │  │  Cartesia   │     ││
│  │  │   STT       │─►│ LLM Adapter │─►│  TTS        │     ││
│  │  │  (Nova-3)   │  │(Groq/Claude)│  │  (Sonic)    │     ││
│  │  └─────────────┘  └─────────────┘  └─────────────┘     ││
│  │                          │                              ││
│  │  ┌─────────────────────────────────────────────────┐   ││
│  │  │     Conversation State Machine (Custom)         │   ││
│  │  │     - Phase tracking                            │   ││
│  │  │     - Intent detection                          │   ││
│  │  │     - Tool execution                            │   ││
│  │  └─────────────────────────────────────────────────┘   ││
│  └─────────────────────────────────────────────────────────┘│
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  Observability: Weave (W&B)                             ││
│  │  - CallTracer, TurnTracer                               ││
│  │  - Custom hierarchical tracing                          ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
```

**Issues with Current Stack:**
1. Custom LLM adapter layer - maintaining two adapters (Groq, Claude)
2. Custom state machine - complex to maintain
3. Weave tracing - blocking calls, no voice-specific features
4. No prompt versioning or management
5. Tool calling only in Claude adapter, not Groq

### Target Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     TARGET STACK                             │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  Twilio SIP ──► LiveKit Server ──► LiveKit Agents (Node.js) │
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐│
│  │              VoicePipelineAgent                         ││
│  │  ┌─────────────┐                    ┌─────────────┐     ││
│  │  │   Deepgram  │                    │  Cartesia   │     ││
│  │  │   STT       │───┐          ┌────►│  TTS        │     ││
│  │  │  (Nova-3)   │   │          │     │  (Sonic)    │     ││
│  │  └─────────────┘   │          │     └─────────────┘     ││
│  │                    ▼          │                         ││
│  │  ┌───────────────────────────────────────────────────┐  ││
│  │  │                  MASTRA                           │  ││
│  │  │  ┌─────────────────────────────────────────────┐  │  ││
│  │  │  │  Agent: Luna                                │  │  ││
│  │  │  │  - System prompt (Langfuse managed)         │  │  ││
│  │  │  │  - Tools: confirm, reschedule, cancel, end  │  │  ││
│  │  │  │  - Model: Claude Haiku / Groq Llama         │  │  ││
│  │  │  └─────────────────────────────────────────────┘  │  ││
│  │  │  ┌─────────────────────────────────────────────┐  │  ││
│  │  │  │  Workflow: Appointment Confirmation         │  │  ││
│  │  │  │  greeting → verification → confirmation →   │  │  ││
│  │  │  │  → reminders → closing                      │  │  ││
│  │  │  └─────────────────────────────────────────────┘  │  ││
│  │  │  ┌─────────────────────────────────────────────┐  │  ││
│  │  │  │  Memory: Conversation context               │  │  ││
│  │  │  └─────────────────────────────────────────────┘  │──┼│
│  │  └───────────────────────────────────────────────────┘  ││
│  └─────────────────────────────────────────────────────────┘│
│                              │                               │
│  ┌───────────────────────────▼─────────────────────────────┐│
│  │  Observability: Langfuse (via @mastra/langfuse)         ││
│  │  - Automatic tracing from Mastra                        ││
│  │  - TTFB, token usage, latency metrics                   ││
│  │  - Prompt versioning & management                       ││
│  │  - Evaluation scores                                    ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
```

## Component Responsibilities

### LiveKit Agents (Keep)

| Responsibility | Details |
|---------------|---------|
| Telephony | SIP trunk integration with Twilio |
| Real-time transport | WebRTC for audio/video |
| STT orchestration | Deepgram Nova-3 Medical integration |
| TTS orchestration | Cartesia Sonic integration |
| VAD | Silero voice activity detection |
| Noise cancellation | Krisp integration |
| Recording | Egress to MinIO |

**Why LiveKit?** Only framework with production-grade SIP/telephony support in Node.js.

### Mastra (New)

| Responsibility | Details |
|---------------|---------|
| LLM orchestration | Unified interface to 40+ providers |
| Agent definition | Declarative agent with tools |
| Workflow engine | Graph-based state machine |
| Memory | Conversation context management |
| Tool calling | Unified tool interface |
| Prompt management | Integration with Langfuse |

**Why Mastra?**
- Native Langfuse integration
- Replaces our custom LLM adapters
- Replaces our custom state machine
- Built-in prompt versioning

### Langfuse (New)

| Responsibility | Details |
|---------------|---------|
| Tracing | Automatic via `@mastra/langfuse` |
| Metrics | TTFB, tokens, latency |
| Prompt management | Version control, A/B testing |
| Evaluation | Quality scores, human feedback |
| Cost tracking | Per-call cost breakdown |

**Why Langfuse?**
- Native Mastra integration
- Voice AI-specific features (TTFB)
- Self-hosting option for HIPAA
- Better than Weave for LLM observability

## Integration Pattern

### Data Flow

```
Phone Call
    │
    ▼
┌─────────────────────────────────────────────────┐
│ LiveKit Agents - VoicePipelineAgent             │
│                                                  │
│  Audio In ──► Deepgram STT ──► Text            │
│                                  │              │
│                                  ▼              │
│                          ┌──────────────┐       │
│                          │    Mastra    │       │
│                          │    Agent     │◄─────┐│
│                          │              │      ││
│                          │  .generate() │──────┘│
│                          └──────────────┘       │
│                                  │              │
│                                  ▼              │
│  Audio Out ◄── Cartesia TTS ◄── Text           │
│                                                  │
└─────────────────────────────────────────────────┘
```

### Code Integration Example

```typescript
// mastra-client.ts - NEW
import { Mastra, Agent } from "@mastra/core";
import { LangfuseExporter } from "@mastra/langfuse";
import { createTool } from "@mastra/core/tools";

// Initialize Mastra with Langfuse
export const mastra = new Mastra({
  observability: {
    configs: {
      langfuse: {
        serviceName: "voice-agent",
        exporters: [
          new LangfuseExporter({
            publicKey: process.env.LANGFUSE_PUBLIC_KEY!,
            secretKey: process.env.LANGFUSE_SECRET_KEY!,
            baseUrl: process.env.LANGFUSE_BASE_URL,
            realtime: true,
          }),
        ],
      },
    },
  },
});

// Define tools
const confirmAppointment = createTool({
  name: "confirm_appointment",
  description: "Confirm the patient's appointment",
  parameters: z.object({
    appointmentId: z.string(),
    confirmed: z.boolean(),
  }),
  execute: async ({ appointmentId, confirmed }) => {
    // Call EHR backend
    return { success: true };
  },
});

// Define agent
export const lunaAgent = mastra.agent({
  name: "luna",
  model: {
    provider: "ANTHROPIC",
    name: "claude-3-5-haiku-20241022",
  },
  instructions: `You are Luna, a friendly medical office assistant...`,
  tools: [confirmAppointment, rescheduleAppointment, endCall],
});
```

```typescript
// livekit-agent.ts - MODIFIED
import { lunaAgent } from "./mastra-client";

// In the assistant response handler
assistant.on("agentTranscriptReceived", async (msg) => {
  if (msg.role === "user") {
    // Use Mastra agent instead of custom LLM adapter
    const response = await lunaAgent.generate({
      input: msg.content,
      context: {
        phase: stateMachine.getPhase(),
        patient: stateMachine.getContext().patient,
        appointment: stateMachine.getContext().appointment,
      },
    });

    // Mastra automatically logs to Langfuse
    // No manual tracing needed!

    // Stream response to TTS
    for await (const chunk of response.textStream) {
      assistant.say(chunk, { allowInterruptions: true });
    }

    // Handle tool calls
    for (const toolCall of await response.toolCalls) {
      if (toolCall.name === "end_call") {
        assistant.endCall();
      }
    }
  }
});
```

## Migration Plan

### Phase 1: Add Mastra & Langfuse (Week 1)

1. **Install dependencies**
   ```bash
   pnpm add @mastra/core @mastra/langfuse langfuse
   ```

2. **Create Mastra client**
   - Define Luna agent with tools
   - Configure Langfuse exporter
   - Test agent in isolation

3. **Add feature flag**
   ```env
   ORCHESTRATION_ENGINE=mastra  # or 'legacy'
   ```

4. **Run parallel**
   - Both Weave and Langfuse tracing
   - Compare metrics in both dashboards

### Phase 2: Integration (Week 2)

1. **Replace LLM adapter calls**
   - Swap `generateResponse()` with `lunaAgent.generate()`
   - Keep LiveKit pipeline unchanged

2. **Migrate state machine to Mastra workflow**
   - Define workflow with `.then()`, `.branch()`
   - Map conversation phases to workflow steps

3. **Test thoroughly**
   - Call flow testing
   - Tool execution
   - Latency comparison

### Phase 3: Cleanup (Week 3)

1. **Remove legacy code**
   - Delete `weave.ts`
   - Delete custom LLM adapters
   - Remove Weave dependency

2. **Migrate prompts to Langfuse**
   - Import system prompts
   - Set up versioning

3. **Documentation**
   - Update architecture docs
   - Add runbooks for Langfuse

## Configuration

### Environment Variables

```env
# Mastra
MASTRA_LOG_LEVEL=info

# LLM Providers
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-3-5-haiku-20241022
GROQ_API_KEY=gsk_...

# Langfuse
LANGFUSE_PUBLIC_KEY=pk-lf-...
LANGFUSE_SECRET_KEY=sk-lf-...
LANGFUSE_BASE_URL=https://cloud.langfuse.com
# or https://us.cloud.langfuse.com for US region
# or http://localhost:3000 for self-hosted

# Feature Flags
ORCHESTRATION_ENGINE=mastra  # 'mastra' or 'legacy'
TRACING_PROVIDER=langfuse    # 'langfuse', 'weave', or 'both'
```

### Package.json Changes

```json
{
  "dependencies": {
    "@mastra/core": "^0.x.x",
    "@mastra/langfuse": "^0.x.x",
    "langfuse": "^3.x.x",
    // Remove:
    // "weave": "..."
  }
}
```

## Benefits of Target Architecture

| Aspect | Current | Target | Improvement |
|--------|---------|--------|-------------|
| LLM adapter code | ~500 lines custom | ~50 lines Mastra | 90% less code |
| State machine | Custom, brittle | Mastra workflows | Declarative, testable |
| Tracing | Manual, blocking | Automatic, async | Zero overhead |
| Prompt management | Hardcoded | Langfuse versioned | A/B testing, rollback |
| Provider switching | Code changes | Config change | Runtime flexibility |
| Observability | W&B (general ML) | Langfuse (LLM-specific) | Better insights |

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Mastra is young framework | Pin versions, test thoroughly |
| LiveKit + Mastra integration untested | Proof of concept first |
| Langfuse cloud costs | Self-host if needed |
| Migration disrupts production | Feature flags, parallel running |

## Open Questions

1. **Mastra streaming latency** - Does Mastra add latency to streaming responses? Need to benchmark.

2. **Mastra memory integration** - Can we use Mastra's memory with LiveKit's conversation context?

3. **Workflow vs Agent** - Should we use Mastra workflows for the conversation flow, or just use the agent with tool calling?

4. **Self-hosted Langfuse** - When should we move from cloud to self-hosted?

## Next Steps

1. [ ] Create proof-of-concept branch
2. [ ] Install Mastra and Langfuse
3. [ ] Define Luna agent with Mastra
4. [ ] Test Langfuse tracing in isolation
5. [ ] Benchmark latency (Mastra vs current adapters)
6. [ ] Integrate with LiveKit pipeline
7. [ ] Run parallel tracing (Weave + Langfuse)
8. [ ] Migrate to Mastra fully
9. [ ] Remove Weave

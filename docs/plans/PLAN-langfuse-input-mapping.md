# Plan: Fix Langfuse LLM Input/Output Mapping

> **Status**: Partially Resolved (2026-01-31)
> See [langfuse-otel-guide.md](./langfuse-otel-guide.md) for comprehensive learnings.

## Problem Statement

Langfuse traces from LiveKit's native OpenTelemetry integration are missing LLM inputs. The Input field shows "undefined" or "null" while Output shows the completion correctly.

## Current State

### What Works
- Traces are being sent to Langfuse successfully
- Session grouping works (can filter by call/room name)
- Trace hierarchy is correct: `agent_session` → `agent_turn` → `llm_node` → `llm_request`
- LLM Output is captured correctly
- Token counts are captured (`3,981 → 21` format showing input → output tokens)
- Metadata contains the conversation context in `lk.chat_ctx`

### What's Broken
1. **LLM Input shows "undefined"** - The prompt/messages aren't mapped to Langfuse's Input field
2. **User turn Input shows "null"** - User transcript is in metadata but not in Input field
3. **Cost calculation is $0.00** - Model isn't being identified for pricing

## Root Cause Analysis

LiveKit's OpenTelemetry instrumentation uses **custom attributes** instead of standard OpenTelemetry semantic conventions for generative AI:

### LiveKit Attributes (what we have)
```
lk.chat_ctx.items          → Array of conversation messages
lk.user_transcript         → User's speech text
lk.transcript_confidence   → STT confidence
lk.function_tools          → Available tools array
```

### Langfuse/OpenTelemetry Expected Attributes
```
gen_ai.prompt              → Input (what Langfuse displays)
gen_ai.completion          → Output
gen_ai.request.model       → Model name for cost calculation
gen_ai.usage.prompt_tokens → Token counts
```

## Evidence from Screenshots

### llm_node observation:
- **Input**: `undefined`
- **Output**: `"I'm calling to confirm the appointment for Follow Up on January 6 at 11:30 AM with Doctor Julio Vega. Does that still work?"`
- **Metadata.lk.chat_ctx**: Contains full conversation with items array including system prompt and messages

### user_turn observation:
- **Input**: `null`
- **Output**: `undefined`
- **Metadata.lk.user_transcript**: `"Nope."`
- **Metadata.lk.transcript_confidence**: `"1"`

## Proposed Solution

Create a **custom OpenTelemetry SpanProcessor** that transforms LiveKit's attributes to Langfuse's expected format before export.

### Approach: Attribute Transformer SpanProcessor

```typescript
class LangfuseAttributeTransformer implements SpanProcessor {
  onEnd(span: ReadableSpan): void {
    const attrs = span.attributes;

    // Transform llm_node spans
    if (span.name === 'llm_node' || span.name === 'llm_request') {
      // Extract chat context and format as input
      const chatCtx = attrs['lk.chat_ctx'];
      if (chatCtx) {
        const messages = JSON.parse(chatCtx).items;
        // Set as gen_ai.prompt for Langfuse
        span.attributes['gen_ai.prompt'] = JSON.stringify(messages);
      }

      // Set model for cost calculation
      span.attributes['gen_ai.request.model'] = 'qwen/qwen3-32b';
    }

    // Transform user_turn spans
    if (span.name === 'user_turn') {
      const transcript = attrs['lk.user_transcript'];
      if (transcript) {
        span.attributes['gen_ai.prompt'] = transcript;
      }
    }
  }
}
```

### Integration Point

In `src/observability/langfuse.ts`, add the transformer before the BatchSpanProcessor:

```typescript
// Create tracer provider
tracerProvider = new NodeTracerProvider({ resource });

// Add attribute transformer FIRST (processes spans before export)
tracerProvider.addSpanProcessor(new LangfuseAttributeTransformer());

// Add batch processor for export
tracerProvider.addSpanProcessor(new BatchSpanProcessor(exporter));
```

## Alternative Approaches

### Option 2: Dual Tracing
Use Langfuse SDK directly for LLM calls alongside LiveKit's OpenTelemetry:
- Pro: Full control over what's traced
- Con: Duplicated tracing, more code changes needed in agent

### Option 3: Post-Processing in Langfuse
Use Langfuse's API to update observations after the fact:
- Pro: No changes to agent code
- Con: Delayed, requires separate job, complex

### Option 4: Accept Current State
Keep current setup, use Metadata panel for debugging:
- Pro: No code changes
- Con: Poor UX, harder to analyze calls

## Recommended Approach

**Option 1: Custom SpanProcessor** is recommended because:
1. Minimal code changes (only in langfuse.ts)
2. Transforms data at export time, no agent logic changes
3. Works with LiveKit's existing instrumentation
4. Proper Langfuse display of inputs/outputs

## Implementation Steps

1. Create `LangfuseAttributeTransformer` class implementing `SpanProcessor`
2. Handle span name variations (`llm_node`, `llm_request`, `llm_request_run`)
3. Parse `lk.chat_ctx` JSON and format as messages array
4. Set `gen_ai.request.model` for cost calculation
5. Transform `user_turn` to show transcript as input
6. Add transformer to provider before BatchSpanProcessor
7. Test with a call and verify Langfuse shows inputs correctly

## Files to Modify

| File | Changes |
|------|---------|
| `src/observability/langfuse.ts` | Add LangfuseAttributeTransformer SpanProcessor |

## Success Criteria

1. LLM observations show Input with conversation messages
2. User turn observations show Input with transcript
3. Model name appears for cost calculation
4. No regression in existing trace functionality
5. Session grouping continues to work

## Open Questions

1. Should we format Input as JSON array or concatenated text?
2. Should user_turn show just the latest message or context?
3. Do we need to handle TTS spans differently?

## References

- [Langfuse OpenTelemetry Integration](https://langfuse.com/docs/integrations/opentelemetry)
- [LiveKit Agents Telemetry](https://docs.livekit.io/agents/build/telemetry/)
- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)

---

## Resolution Status (2026-01-31)

### Investigation Findings

Analyzed trace `room-_+12129698870_SesprPigxtXD` with 72 observations:

| What | Status | Notes |
|------|--------|-------|
| Session grouping | ✅ Working | `langfuse.session.id` correctly set on all spans |
| Model attribution | ✅ Working | `gen_ai.request.model` shows `qwen/qwen3-32b` |
| Token tracking | ✅ Working | `gen_ai.usage.*` tokens correctly captured |
| `llm_node` OUTPUT | ✅ Working | Shows LLM responses correctly |
| `llm_node` INPUT | ❌ Not working | `lk.chat_ctx` present but not mapped to INPUT |
| `llm_request` INPUT/OUTPUT | ❌ Not working | Doesn't have `lk.chat_ctx` (it's on parent) |

### Root Cause Discovery

1. **Attribute Priority**: Langfuse prefers `langfuse.observation.input` over `gen_ai.prompt`
2. **Span Data Location**: `lk.chat_ctx` is on `llm_node`, but `llm_request` is the GENERATION type
3. **OUTPUT Mystery**: `llm_node` OUTPUT works via some native LiveKit/Langfuse mechanism we don't control

### Code Changes Made

Updated `src/observability/langfuse.ts` to use highest-priority attribute names:

```typescript
// Before (not working)
attrs["gen_ai.prompt"] = formattedInput;
attrs["gen_ai.completion"] = response;

// After (should work)
attrs["langfuse.observation.input"] = formattedInput;
attrs["langfuse.observation.output"] = response;
attrs["gen_ai.prompt"] = formattedInput;  // fallback
attrs["gen_ai.completion"] = response;    // fallback
attrs["input.value"] = formattedInput;    // fallback
attrs["output.value"] = response;         // fallback
```

### Open Questions Resolved

1. **Format**: Use JSON array for structured data, preserving message roles
2. **User turn**: Show just the transcript (current utterance)
3. **TTS spans**: Added `langfuse.observation.input` for TTS input text

### Next Steps

1. Deploy updated transformer code
2. Make test call to verify INPUT now displays
3. Consider span correlation for `llm_request` GENERATION type

### Query Script

Added `scripts/query-langfuse-trace.ts` for debugging:

```bash
pnpm tsx scripts/query-langfuse-trace.ts "room-_+12125551234_xxx"
```

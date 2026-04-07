# Langfuse OpenTelemetry Integration Guide

This guide documents learnings from integrating LiveKit Agents with Langfuse via OpenTelemetry, including attribute mapping, debugging techniques, and best practices.

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Span Types and Hierarchy](#span-types-and-hierarchy)
- [Attribute Mapping Reference](#attribute-mapping-reference)
- [Langfuse Attribute Priority](#langfuse-attribute-priority)
- [Debugging Traces](#debugging-traces)
- [Common Issues and Solutions](#common-issues-and-solutions)
- [Best Practices](#best-practices)
- [Query Script Reference](#query-script-reference)

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Voice Agent Tracing Flow                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  LiveKit Agents          Custom Transformer          Langfuse            │
│  ┌─────────────┐        ┌──────────────────┐       ┌──────────────┐     │
│  │ Native OTEL │   →    │ LangfuseTransform│   →   │ OTLP Endpoint│     │
│  │ Telemetry   │        │ ingExporter      │       │ /api/public/ │     │
│  │             │        │                  │       │ otel/v1/traces│    │
│  │ lk.* attrs  │        │ Maps lk.* →      │       │              │     │
│  │             │        │ langfuse.* /     │       │ INPUT/OUTPUT │     │
│  │             │        │ gen_ai.* attrs   │       │ display      │     │
│  └─────────────┘        └──────────────────┘       └──────────────┘     │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

### Key Components

| Component | Purpose | Location |
|-----------|---------|----------|
| `NodeTracerProvider` | OpenTelemetry tracer setup | `src/observability/langfuse.ts` |
| `LangfuseTransformingExporter` | Attribute transformation | `src/observability/langfuse.ts` |
| `OTLPTraceExporter` | HTTP export to Langfuse | `@opentelemetry/exporter-trace-otlp-proto` |
| `setTracerProvider()` | LiveKit telemetry hook | `@livekit/agents` |

---

## Span Types and Hierarchy

LiveKit Agents creates a rich hierarchy of spans. Understanding this is critical for debugging.

### Span Hierarchy

```
agent_session                    # Root span for entire call
├── user_turn                    # User speaking + STT processing
│   └── user_speaking (multiple) # Individual speech segments
├── agent_turn                   # Agent response turn
│   ├── llm_node                 # LLM processing wrapper
│   │   ├── llm_request          # Actual LLM API call (GENERATION type)
│   │   └── llm_request_run      # Retry wrapper
│   ├── tts_node                 # TTS processing wrapper
│   │   ├── tts_request          # Actual TTS API call
│   │   └── tts_request_run      # Retry wrapper
│   └── agent_speaking           # Audio playback
└── (repeats for each turn)
```

### Span Type Details

| Span Name | Langfuse Type | Has `lk.chat_ctx` | Has Token Usage | Purpose |
|-----------|---------------|-------------------|-----------------|---------|
| `agent_session` | SPAN | ❌ | ❌ | Call container |
| `user_turn` | SPAN | ❌ | ❌ | User speech segment |
| `agent_turn` | SPAN | ❌ | ❌ | Agent response segment |
| `llm_node` | SPAN | ✅ | ❌ | LLM orchestration |
| `llm_request` | **GENERATION** | ❌ | ✅ | Actual LLM call |
| `tts_node` | SPAN | ❌ | ❌ | TTS orchestration |
| `tts_request` | SPAN | ❌ | ❌ | Actual TTS call |

**Critical Insight**: The `llm_request` span (marked as GENERATION in Langfuse for cost tracking) does NOT have the prompt data (`lk.chat_ctx`). The prompt is on the parent `llm_node` span.

---

## Attribute Mapping Reference

### LiveKit Native Attributes

| Attribute | Location | Type | Example |
|-----------|----------|------|---------|
| `lk.chat_ctx` | `llm_node` | JSON string | `{"items":[{"role":"system",...}]}` |
| `lk.response.text` | (rarely set) | string | LLM response text |
| `lk.user_transcript` | `user_turn` | string | `"Hello, this is John"` |
| `lk.transcript_confidence` | `user_turn` | number | `0.9987` |
| `lk.transcription_delay` | `user_turn` | object | `{"intValue":0}` |
| `lk.end_of_turn_delay` | `user_turn` | number | `2` |
| `lk.function_tools` | `llm_node` | array | `["end_call"]` |
| `lk.llm_metrics` | `llm_request` | JSON | Token counts, timing |
| `lk.tts_metrics` | `tts_request` | JSON | TTFB, duration |
| `lk.tts.label` | `tts_request` | string | `"cartesia.TTS"` |
| `lk.agent_label` | `agent_session` | string | `"healthcare_assistant"` |
| `lk.room_name` | Various | string | `"room-_+12129698870_xxx"` |
| `lk.speech_id` | `agent_turn` | string | `"speech_83314b26-8fa"` |
| `lk.user_input` | `agent_turn` | string | User message triggering turn |
| `lk.retry_count` | `*_run` spans | object | `{"intValue":0}` |

### Langfuse Attribute Priority

Langfuse reads INPUT/OUTPUT from attributes in this priority order:

**For INPUT:**
1. `langfuse.observation.input` (highest priority)
2. `gen_ai.prompt`
3. `input.value`

**For OUTPUT:**
1. `langfuse.observation.output` (highest priority)
2. `gen_ai.completion`
3. `output.value`

**For Model:**
1. `langfuse.observation.model.name`
2. `gen_ai.request.model`

**Best Practice**: Set ALL variants for maximum compatibility:

```typescript
// In transformer
attrs["langfuse.observation.input"] = formattedInput;
attrs["gen_ai.prompt"] = formattedInput;
attrs["input.value"] = formattedInput;
```

### Session Grouping

To group all traces from a call together:

```typescript
attrs["langfuse.session.id"] = roomName;  // e.g., "room-_+12129698870_xxx"
```

This enables the Langfuse Sessions view to show all traces for one call.

---

## Debugging Traces

### Query Script

Use the query script to pull and analyze traces:

```bash
# Query specific room
pnpm tsx scripts/query-langfuse-trace.ts "room-_+12129698870_SesprPigxtXD"

# Query default test room
pnpm tsx scripts/query-langfuse-trace.ts
```

### What to Check

1. **Session Grouping**: All observations should have `langfuse.session.id` set
2. **Span Counts**: Expect roughly 10-15 observations per conversation turn
3. **INPUT/OUTPUT**: Check if these fields are populated (not null)
4. **Metadata Attributes**: Look for `lk.*` and `gen_ai.*` attributes

### Diagnostic Table

Run this analysis to understand attribute presence:

```
| Span Type       | Count | lk.chat_ctx | lk.response.text | INPUT | OUTPUT |
|-----------------|-------|-------------|------------------|-------|--------|
| llm_node        |     6 |           6 |                0 |     0 |      6 |
| llm_request     |     6 |           0 |                0 |     0 |      0 |
| user_turn       |     5 |           0 |                0 |     0 |      0 |
```

**Interpretation**:
- `llm_node` has `lk.chat_ctx` (6/6) - this is where prompt data lives
- `llm_request` has no `lk.chat_ctx` (0/6) - but this is the GENERATION type
- `llm_node` OUTPUT works (6/6) but INPUT doesn't (0/6) - transformation issue

---

## Common Issues and Solutions

### Issue 1: INPUT shows "null" on LLM spans

**Symptom**: Langfuse shows `null` or `undefined` for Input field on LLM generations.

**Root Cause**: Transformer uses `gen_ai.prompt` but Langfuse prefers `langfuse.observation.input`.

**Solution**: Set all attribute variants:

```typescript
attrs["langfuse.observation.input"] = formattedInput;
attrs["gen_ai.prompt"] = formattedInput;
attrs["input.value"] = formattedInput;
```

### Issue 2: GENERATION spans missing prompt data

**Symptom**: `llm_request` (GENERATION type) has no input/output, but metrics are present.

**Root Cause**: LiveKit puts `lk.chat_ctx` on `llm_node`, not `llm_request`.

**Current Workaround**: Focus on `llm_node` spans for prompt/completion data. Token usage is still correct on `llm_request`.

**Ideal Solution**: Would require span correlation to copy data from parent span.

### Issue 3: Transformer attributes not appearing

**Symptom**: Added `gen_ai.prompt` in transformer but it's not in Langfuse metadata.

**Debug Steps**:
1. Verify transformer is running (check for `langfuse.session.id`)
2. Check span name matching in condition
3. Verify attribute value is a string (Langfuse may drop non-string values)
4. Check if attribute is in `metadata.attributes` vs top-level

### Issue 4: Session grouping not working

**Symptom**: Traces appear as separate "Unnamed trace" entries.

**Root Cause**: `langfuse.session.id` not being set, or `setTracerProvider()` metadata not propagating.

**Solution**: Set session ID on every span via transformer:

```typescript
// Add to every span, not just via setTracerProvider
attrs["langfuse.session.id"] = roomName;
attrs["call.id"] = roomName;  // Additional identifier
```

### Issue 5: Model not showing for cost calculation

**Symptom**: Langfuse shows $0.00 for cost, model field empty.

**Solution**: Set model on all LLM spans:

```typescript
if (!attrs["gen_ai.request.model"]) {
  attrs["gen_ai.request.model"] = "qwen/qwen3-32b";
}
```

---

## Best Practices

### 1. Always Use Multiple Attribute Names

```typescript
// For inputs
attrs["langfuse.observation.input"] = value;
attrs["gen_ai.prompt"] = value;
attrs["input.value"] = value;

// For outputs
attrs["langfuse.observation.output"] = value;
attrs["gen_ai.completion"] = value;
attrs["output.value"] = value;
```

### 2. Use TransformingExporter, Not SpanProcessor

OpenTelemetry `ReadableSpan` is immutable in `SpanProcessor.onEnd()`. Use a custom `SpanExporter` wrapper that transforms spans before delegation:

```typescript
class LangfuseTransformingExporter implements SpanExporter {
  export(spans: ReadableSpan[], callback): void {
    const transformed = spans.map(span => this.transformSpan(span));
    this.delegate.export(transformed, callback);
  }

  private transformSpan(span: ReadableSpan): ReadableSpan {
    // Create proxy with modified attributes
    const attrs = { ...span.attributes };
    // ... modify attrs ...
    return new Proxy(span, {
      get(target, prop) {
        if (prop === "attributes") return attrs;
        return target[prop];
      },
    }) as ReadableSpan;
  }
}
```

### 3. Set Session ID on Every Span

Don't rely solely on `setTracerProvider(provider, { metadata })`. Set it explicitly in the transformer for reliability:

```typescript
// In transformSpan, always add:
attrs["langfuse.session.id"] = this.currentSessionId;
```

### 4. Parse `lk.chat_ctx` Carefully

The structure can vary:

```typescript
const chatCtx = attrs["lk.chat_ctx"];
if (chatCtx && typeof chatCtx === "string") {
  try {
    const parsed = JSON.parse(chatCtx);
    // Handle both formats
    const messages = parsed.items || parsed;
    attrs["langfuse.observation.input"] = JSON.stringify(messages);
  } catch {
    // Fallback to raw value
    attrs["langfuse.observation.input"] = chatCtx;
  }
}
```

### 5. Verify Traces After Deployment

After any change to tracing code:

1. Make a test call
2. Run the query script to verify attributes
3. Check Langfuse UI for INPUT/OUTPUT display
4. Verify session grouping in Sessions view

### 6. Keep Query Script Updated

The `scripts/query-langfuse-trace.ts` script is essential for debugging. Keep it in the repo and update it as the tracing evolves.

---

## Query Script Reference

### Basic Usage

```bash
# Query by room name
pnpm tsx scripts/query-langfuse-trace.ts "room-_+12125551234_AbCdEfGh"
```

### Key Metrics to Extract

The script should report:

1. **Trace count** for the session
2. **Observation count** by span type
3. **Attribute presence** (which spans have which attributes)
4. **INPUT/OUTPUT status** for each span type
5. **Sample data** for debugging

### Example Output

```
=== Analyzing attribute presence across span types ===

Room: room-_+12129698870_SesprPigxtXD

| Span Type       | Count | lk.chat_ctx | INPUT | OUTPUT |
|-----------------|-------|-------------|-------|--------|
| user_speaking   |    18 |           0 |     0 |      0 |
| llm_node        |     6 |           6 |     0 |      6 |  ← prompt here, output works
| llm_request     |     6 |           0 |     0 |      0 |  ← GENERATION type
| user_turn       |     5 |           0 |     0 |      0 |
```

---

## Environment Variables

```env
# Required
LANGFUSE_PUBLIC_KEY=pk-lf-xxxxx
LANGFUSE_SECRET_KEY=sk-lf-xxxxx
LANGFUSE_BASE_URL=https://langfuse.your-domain.com

# Optional
LANGFUSE_DEFAULT_MODEL=qwen/qwen3-32b  # For cost calculation
```

---

## References

- [Langfuse OTEL Integration](https://langfuse.com/docs/integrations/opentelemetry)
- [Langfuse Attribute Reference](https://langfuse.com/docs/integrations/opentelemetry#attribute-mapping)
- [LiveKit Agents Telemetry](https://docs.livekit.io/agents/build/telemetry/)
- [OpenTelemetry GenAI Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/)

---

## Changelog

| Date | Change |
|------|--------|
| 2026-01-31 | Initial guide based on trace debugging session |
| 2026-01-31 | Documented attribute priority discovery |
| 2026-01-31 | Added span hierarchy analysis |

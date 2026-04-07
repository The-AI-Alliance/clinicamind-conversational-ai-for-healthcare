# Observability Fix Plan: Langfuse + Weave

## Current State

### What's Working
- **Langfuse**: Traces ARE being captured via LiveKit's native OpenTelemetry
- **Langfuse**: Rich metadata visible (token counts, latencies, model info)
- **Voice Dashboard**: Call recordings, transcripts, performance metrics work

### What's Broken
1. **Langfuse Input/Output Display**: Shows `null`/`undefined` instead of actual messages
2. **Langfuse Trace Grouping**: Still "Unnamed trace", no session grouping by room name
3. **Weave Traces**: Not showing on voice-dashboard at all (regression)

---

## Root Cause Analysis

### Issue 1: Langfuse Input/Output Display

**Problem**: LiveKit uses `lk.*` attribute namespace, Langfuse expects `langfuse.observation.*`

| LiveKit Attribute | Langfuse Expected | Purpose |
|-------------------|-------------------|---------|
| `lk.chat_ctx` | `langfuse.observation.input` | Chat messages input |
| `lk.response.text` | `langfuse.observation.output` | LLM response output |
| `lk.user_input` | `langfuse.observation.input` | User's spoken input |
| `lk.input_text` | `langfuse.observation.input` | TTS input text |

**Evidence**: Metadata shows `lk.llm_metrics` with all data, but Input/Output fields empty.

**Solution**: Custom transforming exporter that maps attributes before sending to Langfuse.

### Issue 2: Langfuse Session Grouping

**Problem**: `setLangfuseSession()` may not be propagating metadata correctly.

**Evidence**: Traces still show as "Unnamed trace", multiple separate traces per call.

**Solution**:
- Verify `setTracerProvider(provider, { metadata })` actually works in Node.js SDK
- May need to set attributes directly on spans instead

### Issue 3: Weave Traces Missing

**Problem**: Weave traces stopped appearing on voice-dashboard.

**Possible Causes**:
1. Weave not initializing in job subprocess (async initialization race condition)
2. `callTracer.start()` failing silently
3. Weave flush not happening on call end
4. Environment variables not available in subprocess

**Evidence**:
- Main worker logs show "Weave initialized"
- Job subprocess logs not captured (can't see if Weave init runs there)
- Dashboard shows "No traces available"

---

## Implementation Plan

### Phase 1: Fix Weave (Restore Existing Functionality)

**Goal**: Get Weave traces working again on voice-dashboard.

**Steps**:

1. **Add logging to diagnose subprocess initialization**
   ```typescript
   // In entry function, add explicit Weave check
   if (!weave.isInitialized()) {
     logger.warn('Weave not initialized in job subprocess - reinitializing');
     await weave.init(project);
   }
   ```

2. **Ensure Weave flushes on call end**
   ```typescript
   // In shutdown callback
   await callTracer.end(); // Make sure this is called
   await weave.flush();    // Force flush before process exits
   ```

3. **Add error boundaries around Weave calls**
   - Wrap all `callTracer.*` calls in try-catch
   - Log errors instead of silently failing

4. **Test**: Make call, verify traces appear on dashboard

**Files to modify**:
- `workers/livekit-agent.ts` - Add Weave initialization check in entry
- `src/observability/weave.ts` - Add `isInitialized()` check, improve error handling

### Phase 2: Fix Langfuse Attribute Transformation

**Goal**: Make Input/Output display correctly in Langfuse UI.

**Approach**: Custom SpanExporter wrapper (not SpanProcessor - ReadableSpan is immutable)

**Steps**:

1. **Create TransformingExporter class**
   ```typescript
   class LangfuseTransformingExporter implements SpanExporter {
     export(spans: ReadableSpan[], callback): void {
       const transformed = spans.map(span => this.transformSpan(span));
       this.delegate.export(transformed, callback);
     }

     private transformSpan(span: ReadableSpan): ReadableSpan {
       // Create new span object with transformed attributes
       // Map lk.* -> langfuse.observation.*
     }
   }
   ```

2. **Implement attribute mapping logic**
   - LLM spans: `lk.chat_ctx` → `langfuse.observation.input`
   - LLM spans: `lk.response.text` → `langfuse.observation.output`
   - Turn spans: `lk.user_input` → input, response → output
   - TTS spans: `lk.input_text` → input
   - Tool spans: `lk.function_tool.*` → tool input/output

3. **Add session metadata to all spans**
   - `langfuse.session.id` = room name
   - `langfuse.trace.name` = span name for root spans

4. **Test**: Make call, verify Input/Output shows in Langfuse UI

**Files to modify**:
- `src/observability/langfuse.ts` - Implement TransformingExporter

### Phase 3: Fix Session Grouping

**Goal**: Group all traces from one call together in Langfuse Sessions view.

**Steps**:

1. **Add `langfuse.session.id` in TransformingExporter**
   - Extract room name from `lk.room_name` attribute
   - Add to every span

2. **Set trace name for root spans**
   - Check `!span.parentSpanId`
   - Set `langfuse.trace.name` = meaningful name (e.g., "voice-call" or room name)

3. **Test**: Make call, check Langfuse Sessions view for grouping

**Files to modify**:
- `src/observability/langfuse.ts` - Add session/trace attributes in transformer

---

## Testing Plan

### Test 1: Weave Basic
1. Start agent locally
2. Make test call
3. Check voice-dashboard → Call → Traces tab
4. **Expected**: See LLM turns, STT, TTS traces

### Test 2: Langfuse Input/Output
1. Make test call
2. Open Langfuse → Tracing
3. Click on `llm_node` or `llm_request` span
4. **Expected**: Input shows messages array, Output shows assistant response

### Test 3: Langfuse Session Grouping
1. Make test call
2. Open Langfuse → Sessions
3. **Expected**: See session with room name, containing all related traces

### Test 4: End-to-End
1. Make full call with multiple turns
2. Verify both dashboards show complete data
3. Compare token counts match between Weave and Langfuse

---

## File Changes Summary

| File | Changes |
|------|---------|
| `workers/livekit-agent.ts` | Add Weave subprocess init check, ensure flush on end |
| `src/observability/weave.ts` | Add `isInitialized()`, improve error handling |
| `src/observability/langfuse.ts` | Implement TransformingExporter with attribute mapping |

---

## Risks & Mitigations

1. **TransformingExporter performance**
   - Risk: JSON parsing/stringifying on every span could add latency
   - Mitigation: Only transform spans that have relevant attributes

2. **Weave subprocess initialization**
   - Risk: Re-initializing Weave per call could cause issues
   - Mitigation: Check if already initialized before re-init

3. **Attribute name changes in LiveKit**
   - Risk: Future LiveKit versions might change attribute names
   - Mitigation: Document expected attributes, add fallbacks

---

## Success Criteria

- [ ] Weave traces appear on voice-dashboard for all calls
- [ ] Langfuse Input/Output fields show actual messages (not null/undefined)
- [ ] Langfuse Sessions view groups traces by room name
- [ ] Both systems capture complete call data (LLM, STT, TTS, tools)
- [ ] No performance regression (call latency unchanged)

---

## Order of Implementation

1. **Phase 1 (Weave)** - Restore existing functionality first
2. **Phase 2 (Langfuse attributes)** - Fix display issues
3. **Phase 3 (Langfuse sessions)** - Improve grouping

Estimated effort: 2-3 hours total

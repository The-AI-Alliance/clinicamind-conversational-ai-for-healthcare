# Fix WPM Sample Collection for Preference Learning

## Problem

The preference learner never updates VoiceProfile after calls because `ttsSpeedState.callerWPMSamples` is always empty.

**Root cause chain:**
1. WPM samples are ONLY collected from diarization events (`onDiarization` callback, `livekit-agent.ts:1402-1408`)
2. Diarization starts successfully ("Diarized STT started") but **zero events ever fire**
3. The parallel Deepgram connection opens but never produces transcripts (likely audio format/forwarding issue)
4. The conversation history fallback (`livekit-agent.ts:2127-2160`) updates `callSpeakers` word counts but does NOT feed `ttsSpeedState.callerWPMSamples`
5. `collectCallMetrics()` passes the empty array → preference learner skips with "No valid WPM samples"

**Evidence from production logs** (every call):
```
✅ "Diarized STT started"
✅ "Diarized STT stopped"
✅ "Speaker stats derived from conversation history" (userWordCount: 78, userTurns: 10)
❌ "No valid WPM samples, skipping preference update" (totalSamples: 0)
```

## Solution

Two-part fix: add a conversation-history-based WPM fallback at call end, and add diagnostic logging for the diarization pipeline.

### Part 1: Conversation History WPM Fallback

**File**: `workers/livekit-agent.ts`

**Where**: In the shutdown callback, AFTER the existing conversation history fallback (line ~2160) and BEFORE `collectCallMetrics()` (line ~2255).

**Logic**: When `ttsSpeedState.callerWPMSamples` is still empty after diarization, estimate WPM from conversation history turn pairs:

```typescript
// WPM fallback from conversation history when diarization didn't produce samples
if (ttsSpeedState.callerWPMSamples.length === 0 && callState?.conversationHistory?.length) {
  const history = callState.conversationHistory;

  for (let i = 0; i < history.length; i++) {
    const turn = history[i];
    if (turn.role !== 'user' || !turn.content) continue;

    const wordCount = turn.content.split(/\s+/).filter(w => w.length > 0).length;
    if (wordCount < 3) continue; // Skip minimal turns ("yes", "okay")

    // Find the next turn (assistant response) to estimate user speaking duration
    const nextTurn = history[i + 1];
    if (!nextTurn?.timestamp || !turn.timestamp) continue;

    const userTime = new Date(turn.timestamp).getTime();
    const nextTime = new Date(nextTurn.timestamp).getTime();
    const gapMs = nextTime - userTime;

    // Gap includes: user speaking + STT processing + LLM TTFT
    // Subtract estimated pipeline overhead (~800ms: ~500ms STT + ~300ms LLM start)
    const estimatedSpeakingMs = Math.max(gapMs - 800, wordCount * 200);
    const durationSec = estimatedSpeakingMs / 1000;

    if (durationSec >= 0.5) {
      const wpm = (wordCount / durationSec) * 60;
      if (wpm > 30 && wpm < 300) { // Reasonable range
        ttsSpeedState.callerWPMSamples.push(wpm);
      }
    }
  }

  if (ttsSpeedState.callerWPMSamples.length > 0) {
    const avgWPM = ttsSpeedState.callerWPMSamples.reduce((a, b) => a + b, 0)
                   / ttsSpeedState.callerWPMSamples.length;
    logger.info({
      callId,
      sampleCount: ttsSpeedState.callerWPMSamples.length,
      avgWPM: Math.round(avgWPM),
      source: 'conversation-history',
    }, 'WPM samples estimated from conversation history (diarization fallback)');
  }
}
```

**How per-turn WPM estimation works:**
- For each user turn with ≥3 words, take the gap to the next turn's timestamp
- Subtract ~800ms pipeline overhead (STT finalization + LLM TTFT)
- Minimum 200ms per word floor (caps at 300 WPM)
- Filter to 30-300 WPM range
- Multiple samples per call → preference learner gets real data

### Part 2: Diarization Diagnostic Logging

**File**: `workers/livekit-agent.ts`

Add info-level logging to track diarization pipeline health:

1. **On diarization start** (after line 1462): Log audio forwarding readiness
2. **In diarization event handler** (line 1340): Upgrade first event log from debug to info
3. **At call end** (after diarization stop): Log whether any events were received

```typescript
// Add counter near diarization handler setup
let diarizationEventCount = 0;

// In onDiarization callback (line 1340), after event.type check:
diarizationEventCount++;
if (diarizationEventCount === 1) {
  logger.info({ callId, segmentCount: event.segments.length }, 'First diarization event received');
}

// At call end, before WPM fallback:
logger.info({ callId, diarizationEventCount }, 'Diarization event summary');
```

**File**: `src/stt/diarized-stt.ts`

Add connection lifecycle logging:

1. **On Deepgram Open** (line 117): Already has debug log → upgrade to info
2. **On first transcript** (line 152): Log at info level the first time
3. **On audio push count**: Log periodically that audio is being sent

## Files to Modify

| File | Change |
|------|--------|
| `workers/livekit-agent.ts` | Add WPM fallback from conversation history + diarization diagnostics |
| `src/stt/diarized-stt.ts` | Add info-level diagnostic logging for connection lifecycle |

## Verification

1. **Make a test call** from +12129698870
2. **Check logs at call end** for:
   - `"Diarization event summary"` → shows `diarizationEventCount: 0` (confirming the issue)
   - `"WPM samples estimated from conversation history"` → shows samples and avgWPM
   - `"Updated VoiceProfile conversation preferences"` → preferences actually saved
3. **Make a second call** → verify `"Loaded conversation preferences for returning caller"` shows updated values
4. **Check MongoDB** → VoiceProfile.conversationPreferences should have real data from call metrics

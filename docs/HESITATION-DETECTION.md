# Hesitation Detection Implementation

> **Status:** Implemented and tested (2026-02-02)
> **Branch:** `feat/adaptive-turn-detection`
> **Part of:** Adaptive Turn Detection Plan - Phase 1

## Overview

Hesitation detection prevents the agent from responding prematurely when users say things like "let me think", "one moment", or "hold on". Before this feature, the turn detector would signal end-of-turn during these phrases, causing Luna to interrupt while the user was still thinking.

## The Problem

```
User: "Yes, let me check my calendar..."
Agent: [immediately responds before user finishes]
User: [frustrated] "I wasn't done!"
```

Healthcare callers frequently:
- Need time to check calendars
- Consult with family members present
- Think through their answers
- Are elderly and speak with natural pauses

## The Solution

When a thinking phrase is detected, we call `session.clearUserTurn()` to cancel any pending agent response, giving the user time to finish their thought.

```
User: "Yes, let me check my calendar..."
       ↓
HesitationDetector: "let me check" detected
       ↓
session.clearUserTurn() → cancels pending response
       ↓
Agent waits...
       ↓
User: "...okay, that date works for me."
       ↓
Agent responds normally
```

## Implementation

### Files

| File | Purpose |
|------|---------|
| `src/agent/turn-detection/hesitation-detector.ts` | Core detection logic |
| `src/agent/turn-detection/index.ts` | Module exports |
| `workers/livekit-agent.ts` | Integration with voice pipeline |

### Thinking Phrases Detected

**High confidence (always clears turn):**
- "let me think", "let me see", "let me check"
- "one moment", "one second", "hold on"
- "just a moment", "just a second"
- "give me a moment", "give me a second"
- "wait a moment", "wait a second"
- "checking my calendar", "looking at my schedule"
- "i need to check", "i need to think"
- "i'm thinking"

**Medium confidence (returns 'uncertain'):**
- Trailing patterns: "...", ending with "so", "and", "but"
- Filler words at end: "um", "uh", "hmm"

### Code Flow

```typescript
// In UserInputTranscribed handler
session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
  // Analyze for hesitation
  const result = hesitationDetector.analyze(ev.transcript, ev.isFinal);

  if (result.intent === 'thinking') {
    // Cancel pending response
    session.clearUserTurn();
    hesitationDetector.recordTurnCleared();
    logger.info({
      trigger: result.trigger,
      confidence: result.confidence,
      transcript: ev.transcript,
    }, 'Thinking phrase detected - cleared user turn');
  }
});
```

### Metrics Tracked

At call end, we log:
- `hesitationThinkingPhrases`: Total phrases detected
- `hesitationTurnsCleared`: Total turns cleared

Example from test call:
```json
{
  "hesitationThinkingPhrases": 6,
  "hesitationTurnsCleared": 6
}
```

## Test Results (2026-02-02)

### Test Call 1
| User Said | Phrase Detected | Action |
|-----------|-----------------|--------|
| "Yeah. Let me let me check" | `let me check` | Turn cleared |
| "calendar. One second." | `one second` | Turn cleared |
| "One second" | `one second` | Turn cleared |

**Result:** Luna waited through all thinking phrases, responded only when user finished.

### Test Call 2
| User Said | Phrase Detected | Action |
|-----------|-----------------|--------|
| "Yeah. One second." | `one second` | Turn cleared |
| "So just let me check" | `let me check` | Turn cleared |
| "No. No. I said I'll check my calendar. One second" | `one second` | Turn cleared |
| "Let me see." | `let me see` | Turn cleared |
| "So I'm thinking my" | `i'm thinking` | Turn cleared |
| "One second" | `one second` | Turn cleared |

**Result:** 6 hesitation phrases detected, 6 turns cleared. User reported "phenomenal" waiting behavior.

## Configuration

The detector is instantiated with defaults but can be configured:

```typescript
const hesitationDetector = new HesitationDetector({
  minWordsForTrailing: 2,  // Min words before checking trailing patterns
  detectFillers: true,      // Detect "um", "uh" at end
  detectTrailing: true,     // Detect "..." patterns
});
```

## Limitations

1. **Only detects predefined phrases** - Novel hesitation expressions won't be caught
2. **No context awareness** - "Hold on" as greeting vs thinking phrase
3. **Static thresholds** - Same behavior for all callers regardless of their patterns

These limitations are addressed in Phase 2-4 of the Adaptive Turn Detection plan.

---

## Next Steps: Adaptive Turn Detection Roadmap

### Phase 2: Patient Profile Preferences (Next)

**Goal:** Load and save conversation preferences per speaker

**What it adds:**
- `IConversationPreferences` schema in VoiceProfile
- Load caller preferences at call start (pace, hesitation frequency)
- Save learned preferences after each call
- Initial TTS speed based on prior calls

**Key insight:** First-time callers use conservative defaults. Returning callers get optimized settings based on their history.

**Files to create:**
- `src/agent/adaptive-settings.ts` - Load/calculate settings
- `src/agent/preference-learner.ts` - Post-call learning

### Phase 3: Advanced Cadence Matching

**Goal:** Full cadence matching beyond TTS speed

**What it adds:**
- Pause analyzer (word-level timing from Deepgram)
- Sentence pause insertion for slow speakers
- Response length adjustment (shorter for fast speakers)
- LLM prompt adjustment based on pace

**Key insight:** Speed is one dimension. Full cadence includes pauses, response length, and energy level.

### Phase 4: Cross-Call Intelligence (Future)

**Goal:** Advanced personalization

**What it adds:**
- Voice embedding matching across phone numbers
- Caregiver vs patient preference separation
- Negative signal learning ("I wasn't done talking")
- Dashboard preference management

---

## SDK Workaround: Why clearUserTurn()?

LiveKit's AgentSession configuration is **locked at start**:
- VAD thresholds
- EOT settings
- Turn detection model
- Endpointing delays

These cannot be changed mid-call. But we CAN:
- Call `session.clearUserTurn()` to cancel pending responses
- Adjust TTS speed via `tts.updateOptions()`
- Add response delays before `session.say()`

The hesitation detector uses `clearUserTurn()` as a workaround to effectively extend the turn without changing locked parameters.

---

## References

- [Adaptive Turn Detection Plan](./plans/PLAN-adaptive-turn-detection.md) - Full 4-phase plan
- [Turn Detection Improvements](./plans/PLAN-turn-detection.md) - Static adjustments (completed)
- [LiveKit Turn Detector Docs](https://docs.livekit.io/agents/logic/turns/turn-detector/)

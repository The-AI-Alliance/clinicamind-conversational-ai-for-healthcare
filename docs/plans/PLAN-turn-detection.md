# Turn Detection Improvements Plan

> **Status:** ✅ Implemented (2026-02-01)
> **Branch:** `feat/turn-detection-improvements`
> **Note:** Final values differ from original plan - tuned for hesitant/elderly speakers.

## Objective

Improve turn detection to address:
- **Premature responses** (agent responds before user finishes thinking)
- **Slow response time** (agent waits too long after user finishes)
- **False interruptions** (agent thinks user is interrupting when they're not)

## Approach: Combined Strategy

Implement three complementary improvements:
1. **LiveKit Turn Detector Model** - Context-aware turn detection
2. **Deepgram Flux EOT Tuning** - Optimize endpointing parameters
3. **Revolut's Lessons** - Transcript validation + VAD event coordination

---

## Current State (`workers/livekit-agent.ts`)

```typescript
// VAD (lines 922-934)
vad: await silero.VAD.load({
  activationThreshold: 0.85,
  minSpeechDuration: 0.3,
  minSilenceDuration: 1.0,  // 1 second - may be too long
  sampleRate: 8000,
});

// Turn Detection (lines 1148-1173)
const session = new voice.AgentSession({
  turnDetection: 'stt',  // Using Deepgram Flux native EOT
  stt: new deepgram.STTv2({
    eotThreshold: 0.7,
    eotTimeoutMs: 5000,  // 5 seconds - may be too long
  }),
  voiceOptions: {
    minEndpointingDelay: 1.0,  // 1 second minimum
    minInterruptionWords: 2,
  },
});
```

---

## Implementation Plan

### Step 1: Add LiveKit Turn Detector Model

**File:** `workers/livekit-agent.ts`

**Changes:**
1. Import the turn detector plugin
2. Switch from `'stt'` to `MultilingualModel()`
3. Configure endpointing delays

```typescript
import * as livekit from '@livekit/agents-plugin-livekit';

const session = new voice.AgentSession({
  // Use LiveKit's context-aware turn detector instead of 'stt'
  turnDetection: new livekit.turnDetector.MultilingualModel(),
  vad: ctx.proc.userData.vad as silero.VAD,
  stt: new deepgram.STTv2({
    apiKey: config.deepgram.apiKey,
    model: 'flux-general-en',
    language: 'en',
    // Keep EOT settings as backup signal
    eotThreshold: 0.7,
    eotTimeoutMs: 5000,
  }),
  tts: createFilteredTTS(ttsSpeedState),
  voiceOptions: {
    preemptiveGeneration: true,
    minInterruptionWords: 2,
    // Key parameters for turn detector:
    minEndpointingDelay: 0.5,  // Reduced: respond faster when confident
    maxEndpointingDelay: 3.0,  // New: max wait when user "may continue"
  },
});
```

**Package to install:**
```bash
pnpm add @livekit/agents-plugin-livekit
```

**Model download:** Add to startup/prewarm
```typescript
// In prewarm phase, after VAD load
await livekit.turnDetector.MultilingualModel.downloadModel();
```

---

### Step 2: Tune Deepgram Flux EOT Parameters

**File:** `workers/livekit-agent.ts`

Create configurable EOT settings with environment overrides:

```typescript
// Add to config or at top of file
const TURN_DETECTION_CONFIG = {
  // End-of-turn confidence threshold (0.3-0.9)
  // Lower = faster but more premature, Higher = slower but more complete
  eotThreshold: parseFloat(process.env.EOT_THRESHOLD || '0.65'),  // Reduced from 0.7

  // Max wait after speech before forcing turn end
  // Shorter for younger/confident speakers, longer for elderly/hesitant
  eotTimeoutMs: parseInt(process.env.EOT_TIMEOUT_MS || '4000'),  // Reduced from 5000

  // VAD silence duration before considering speech ended
  minSilenceDuration: parseFloat(process.env.MIN_SILENCE_DURATION || '0.7'),  // Reduced from 1.0
};
```

Apply to VAD and STT:
```typescript
// VAD with tuned settings
proc.userData.vad = await silero.VAD.load({
  activationThreshold: 0.85,
  minSpeechDuration: 0.3,
  minSilenceDuration: TURN_DETECTION_CONFIG.minSilenceDuration,  // Now 0.7s
  sampleRate: 8000,
});

// STT with tuned EOT
stt: new deepgram.STTv2({
  apiKey: config.deepgram.apiKey,
  model: 'flux-general-en',
  language: 'en',
  eotThreshold: TURN_DETECTION_CONFIG.eotThreshold,  // Now 0.65
  eotTimeoutMs: TURN_DETECTION_CONFIG.eotTimeoutMs,  // Now 4000ms
}),
```

---

### Step 3: Apply Revolut's Lessons

#### Lesson 1: Trigger TT on VAD events, not transcript arrival

The LiveKit turn detector already does this correctly - it evaluates on STT interim results which flow from VAD events. No code change needed, but worth understanding:

```
VAD detects speech → STT processes → Interim transcript → Turn detector evaluates
                                                           ↓
                                                    VAD detects silence → Final decision
```

#### Lesson 2: Wait for transcript before committing turn

**New file:** `src/agent/turn-detection/transcript-validator.ts`

```typescript
import { EventEmitter } from 'events';

export interface TranscriptValidatorConfig {
  // Minimum characters required before committing turn
  minTranscriptLength: number;
  // Max time to wait for transcript after TT says "end"
  transcriptTimeoutMs: number;
}

export class TranscriptValidator extends EventEmitter {
  private config: TranscriptValidatorConfig;
  private pendingTurnEnd: boolean = false;
  private lastTranscript: string = '';
  private turnEndTimeout: NodeJS.Timeout | null = null;

  constructor(config: Partial<TranscriptValidatorConfig> = {}) {
    super();
    this.config = {
      minTranscriptLength: config.minTranscriptLength ?? 3,
      transcriptTimeoutMs: config.transcriptTimeoutMs ?? 500,
    };
  }

  /**
   * Called when turn detector indicates end of turn
   */
  onTurnDetectorEnd(): void {
    if (this.lastTranscript.trim().length >= this.config.minTranscriptLength) {
      // Transcript already available, commit immediately
      this.commitTurn();
    } else {
      // Wait for transcript to arrive
      this.pendingTurnEnd = true;
      this.turnEndTimeout = setTimeout(() => {
        // Fallback: commit even with short/no transcript
        this.commitTurn();
      }, this.config.transcriptTimeoutMs);
    }
  }

  /**
   * Called when new transcript arrives
   */
  onTranscript(transcript: string, isFinal: boolean): void {
    this.lastTranscript = transcript;

    if (this.pendingTurnEnd && transcript.trim().length >= this.config.minTranscriptLength) {
      this.commitTurn();
    }
  }

  /**
   * Reset state for new turn
   */
  onUserSpeechStart(): void {
    this.pendingTurnEnd = false;
    this.lastTranscript = '';
    if (this.turnEndTimeout) {
      clearTimeout(this.turnEndTimeout);
      this.turnEndTimeout = null;
    }
  }

  private commitTurn(): void {
    if (this.turnEndTimeout) {
      clearTimeout(this.turnEndTimeout);
      this.turnEndTimeout = null;
    }
    this.pendingTurnEnd = false;
    this.emit('turnCommitted', this.lastTranscript);
  }
}
```

**Integration in `workers/livekit-agent.ts`:**

```typescript
import { TranscriptValidator } from '../src/agent/turn-detection/transcript-validator';

// After session creation
const transcriptValidator = new TranscriptValidator({
  minTranscriptLength: 3,
  transcriptTimeoutMs: 500,
});

// Hook into session events
session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
  transcriptValidator.onTranscript(ev.transcript, ev.isFinal);
});

// The turn detector's end event will trigger transcript validation
transcriptValidator.on('turnCommitted', (transcript) => {
  logger.debug({ transcript }, 'Turn committed with validated transcript');
  // Turn is now officially committed
});
```

---

### Step 4: Add False Interruption Recovery

**File:** `workers/livekit-agent.ts`

Configure false interruption handling in AgentSession:

```typescript
const session = new voice.AgentSession({
  turnDetection: new livekit.turnDetector.MultilingualModel(),
  // ... other config ...

  // False interruption handling
  falseInterruptionTimeout: 2.0,  // 2 seconds before resuming
  resumeFalseInterruption: true,  // Resume speech after false interrupt

  // Interruption thresholds
  minInterruptionDuration: 0.4,  // Reduced from default 0.5 for responsiveness
  allowInterruptions: true,
});

// Handle false interruption events
session.on(voice.AgentSessionEventTypes.AgentFalseInterruption, () => {
  logger.info({ callId }, 'False interruption detected, resuming speech');
  // Metrics tracking
  metrics.increment('turn_detection.false_interruptions');
});
```

---

## Configuration Summary

### Original Plan vs Actual Implementation

The original plan proposed faster/lower values. After testing, we chose **more conservative values** to better support hesitant and elderly speakers (healthcare use case).

| Parameter | Before | Proposed | **Implemented** | Rationale |
|-----------|--------|----------|-----------------|-----------|
| `turnDetection` | `'stt'` | `MultilingualModel()` | ✅ `MultilingualModel()` | Context-aware, understands "let me think" |
| `eotThreshold` | `0.7` | `0.65` | ✅ **0.75** | Higher = requires more confidence before ending turn |
| `eotTimeoutMs` | `5000` | `4000` | ✅ **5000** | Kept longer for hesitant speakers |
| `minSilenceDuration` | `1.0s` | `0.7s` | ✅ **1.0s** | Kept longer for mid-sentence pauses |
| `minEndpointingDelay` | `1.0s` | `0.5s` | ✅ **1.0s** | Minimum 1 second before responding |
| `maxEndpointingDelay` | N/A | `3.0s` | ✅ **5.0s** | Allows "let me check my calendar" pauses |
| `falseInterruptionTimeout` | N/A | `2.0s` | ❌ Not implemented | Deferred to Phase 2 |

### Key Insight

The more conservative values were chosen because healthcare callers often:
- Pause mid-sentence ("Yes. I think it will... One moment.")
- Need time to check calendars or ask family members
- Are elderly and speak more slowly
- Use hesitation markers frequently ("um", "let me think")

---

## Files to Modify/Create

1. **`workers/livekit-agent.ts`**
   - Add livekit turn detector import
   - Update AgentSession configuration
   - Add environment-configurable EOT settings
   - Add false interruption handling

2. **`src/agent/turn-detection/transcript-validator.ts`** (new)
   - Transcript validation logic per Revolut's Lesson #2

3. **`package.json`**
   - Add `@livekit/agents-plugin-livekit` dependency

4. **`.env.example`** (update)
   - Add `EOT_THRESHOLD`, `EOT_TIMEOUT_MS`, `MIN_SILENCE_DURATION`

---

## Verification Plan

1. **Unit tests** for TranscriptValidator
2. **Integration test** with mock audio showing:
   - User pauses mid-sentence ("I need to... um... schedule")
   - Agent waits appropriately
3. **Manual testing** with real calls:
   - Test hesitant speakers
   - Test fast speakers
   - Test background noise scenarios
4. **Metrics to track:**
   - `turn_detection.premature_responses`
   - `turn_detection.latency_ms`
   - `turn_detection.false_interruptions`
   - Compare before/after deployment

---

## Rollout Strategy

1. **Feature flag** the new turn detector for A/B testing
2. **Start with 10%** of calls using new config
3. **Monitor metrics** for 24-48 hours
4. **Gradually increase** to 50%, then 100%
5. **Tune parameters** based on production data

---

## References

- [LiveKit Turn Detector Plugin Documentation](https://docs.livekit.io/agents/logic/turns/turn-detector/)
- [LiveKit MultilingualModel Reference](https://docs.livekit.io/reference/agents-js/classes/plugins_agents_plugin_silero.turnDetector.MultilingualModel.html)
- [Turns Overview](https://docs.livekit.io/agents/logic-structure/turns/)

---

## Next Steps: Adaptive Turn Detection

This static improvement validates that turn detection tuning has major impact. The next phase will implement **patient-specific adaptive settings**:

1. **Hesitation Detection** - Detect "let me think" phrases and call `clearUserTurn()`
2. **Patient Profiles** - Store conversation preferences per speaker (pace, hesitation frequency)
3. **Cadence Matching** - Full TTS speed + pause matching based on caller patterns

See the Adaptive Turn Detection plan for details.

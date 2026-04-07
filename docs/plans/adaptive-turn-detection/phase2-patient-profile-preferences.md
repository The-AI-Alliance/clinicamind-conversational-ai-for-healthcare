# Phase 2 — Patient Profile Preferences (Completed)

Deep dive into the per-speaker preference learning system: data model, adaptive settings calculator, preference learner, TTS cadence matching, and cross-call speaker identification.

## Data Model: Conversation Preferences

**File:** `src/db/models/voice-profile.model.ts`

```typescript
interface IConversationPreferences {
  preferredPace: 'slow' | 'normal' | 'fast';  // <110, 110-160, >160 WPM
  avgWPM: number;                              // Average words per minute
  avgPauseLength: number;                      // Avg pause between words (ms)
  needsExtraTime: boolean;                     // Uses hesitation markers often
  interruptionTolerance: number;               // 0-1, higher = more tolerant
  hesitationFrequency: number;                 // Events per minute
  preferredTTSSpeed: number;                   // 0.75-1.3
  sampleCount: number;                         // Calls used to calculate
  confidence: 'low' | 'medium' | 'high';       // Based on sample count
  updatedAt: Date;
}
```

## Adaptive Settings Calculator

**File:** `src/agent/adaptive-settings.ts`

Loads preferences and calculates initial session settings:

| Pace | TTS Speed | EOT Threshold | Min Endpoint | Max Endpoint |
|------|-----------|---------------|--------------|--------------|
| Slow | 0.85x | 0.75 | 0.8s | 5.0s |
| Normal | 1.0x | 0.65 | 0.5s | 3.0s |
| Fast | 1.15x | 0.55 | 0.3s | 2.0s |

Additional adjustments for `needsExtraTime` and high `hesitationFrequency`.

### Key Exports

- `loadConversationPreferences(phoneNumber?, patientId?)` — fetches from VoiceProfile or returns defaults
- `calculateInitialSettings(prefs)` — blends learned vs default settings based on confidence
- `classifyPace(wpm)` — slow < 110, normal 110–160, fast > 160
- `wpmToOptimalTTSSpeed(wpm)` — maps WPM to TTS speed range (0.75–1.3)

Returns `AdaptiveCallSettings`:

```typescript
interface AdaptiveCallSettings {
  initialTTSSpeed: number;
  conservativeTurnDetection: boolean;
  confidenceLevel: 'low' | 'medium' | 'high';
  source: 'learned' | 'defaults';
  preferences: IConversationPreferences;
}
```

## Integration Points

### Call Start (`workers/livekit-agent.ts`)

```typescript
// 1. Load adaptive settings based on caller profile
const adaptiveSettings = await getAdaptiveCallSettings({
  phoneNumber: callerPhone,
  patientId: appointmentVars?.mrn,
});

// 2. Use adaptive settings for TURN_DETECTION_CONFIG
const TURN_DETECTION_CONFIG = {
  eotThreshold: adaptiveSettings.eotThreshold,
  eotTimeoutMs: adaptiveSettings.eotTimeoutMs,
  minEndpointingDelay: adaptiveSettings.minEndpointingDelay,
  maxEndpointingDelay: adaptiveSettings.maxEndpointingDelay,
  // ...
};

// 3. Initialize TTS with preferred speed
ttsSpeedState.currentSpeed = adaptiveSettings.initialTTSSpeed;

// 4. Create response pacer
const responsePacer = new ResponsePacer({
  baseDelayMs: adaptiveSettings.conservativeTurnDetection ? 200 : 100,
});
```

### During Call

```typescript
// On transcript received
session.on(UserInputTranscribed, (ev) => {
  responsePacer.processTranscript(ev.transcript, ev.isFinal, ev.words);
});

// On thinking phrase detected - clear premature response
if (hesitationDetector.detectsThinkingPhrase(transcript)) {
  session.clearUserTurn(); // Prevents premature agent response
}
```

### Call End

```typescript
// Collect metrics and update preferences
const callData = {
  wpmSamples: ttsSpeedState.callerWPMSamples,
  hesitationEvents: responsePacer.getHesitationEvents(),
  interruptionCount: usageCollector.getMetrics().interruptionCount,
  // ...
};
await updateSpeakerPreferences(callData);
```

## Preference Learner — Deep Dive

**File:** `src/agent/preference-learner.ts`

### How Preferences Are Learned

Each call generates metrics that update the speaker's profile:

```
CALL METRICS COLLECTED:
├── WPM samples (from diarization)
├── Hesitation events (from transcript analysis)
├── Pause patterns (from Deepgram word timings)
├── Interruption count (times user interrupted agent)
├── TTS speed history (what speeds were used)
└── User requested speed changes (explicit "slow down")
```

### Learning Algorithm: Exponential Moving Average

New preferences are calculated using weighted averages to balance:
- **Stability** — Don't overreact to one unusual call
- **Responsiveness** — Adapt to genuine changes in behavior

```typescript
// Weight decays with sample count (max influence of new data = 10%)
const weight = Math.min(1 / (sampleCount + 1), 0.1);

// Exponential moving average
newAvgWPM = (1 - weight) * currentAvgWPM + weight * callWPM;
```

Explicit speed requests ("slow down", "speak faster") are weighted more heavily with a minimum weight of 0.3, since they represent direct user feedback.

### Confidence Levels

| Sample Count | Confidence | Behavior |
|--------------|------------|----------|
| 1 call | low | Use conservative defaults, blend with learned |
| 2-4 calls | medium | Weight learned preferences more heavily |
| 5+ calls | high | Trust learned preferences, minimal defaults |

```typescript
// Settings blending based on confidence
if (confidence === 'low') {
  settings = blend(defaultSettings, learnedSettings, 0.3);  // 30% learned
} else if (confidence === 'medium') {
  settings = blend(defaultSettings, learnedSettings, 0.7);  // 70% learned
} else {
  settings = learnedSettings;  // 100% learned
}
```

### What Gets Stored in VoiceProfile

```typescript
conversationPreferences: {
  // Pace classification (derived from avgWPM)
  preferredPace: 'slow',        // <110 WPM

  // Raw metrics
  avgWPM: 95,                   // Words per minute average
  avgPauseLength: 450,          // ms between words/phrases
  hesitationFrequency: 3.2,     // Events per minute

  // Derived flags
  needsExtraTime: true,         // High hesitation or explicit requests
  interruptionTolerance: 0.3,   // 0-1, lower = dislikes interruptions

  // Explicit preferences (from user feedback)
  preferredTTSSpeed: 0.85,      // User said "speak slower"

  // Learning metadata
  sampleCount: 7,               // Number of calls analyzed
  confidence: 'high',           // Trust level
  updatedAt: '2026-02-01',      // Last update
}
```

### Learning from Negative Signals

Not just pace, but also what went wrong:

| Signal | What It Means | Preference Update |
|--------|---------------|-------------------|
| User interrupted agent 3+ times | Agent talking too long or too fast | Increase interruptionTolerance decay |
| User said "slow down" | Explicit preference | Set preferredTTSSpeed directly |
| User said "I wasn't done" | Premature response | Increase needsExtraTime flag |
| Long call with few turns | Agent may be talking too much | Note in metadata |
| User asks to repeat | May need slower/clearer | Note for TTS adjustment |

## Cross-Call Speaker Identification

The system uses VoiceProfile to link speakers across calls:

```
CALL 1 (Jan 15):
├── Phone: +1-212-555-1234
├── Speaker 0 identified as "John Smith"
├── Voice embedding stored
└── Preferences: avgWPM=98, needsExtraTime=true

CALL 2 (Jan 22):
├── Phone: +1-212-555-1234 (same number)
├── Profile loaded: "John Smith"
├── Initial settings: slow pace, 0.85x TTS
├── New metrics: avgWPM=102, hesitationFreq=2.8
└── Updated preferences: avgWPM=99, confidence='medium'

CALL 3 (Feb 1):
├── Phone: +1-917-555-9999 (different number!)
├── Voice embedding matches "John Smith"
├── Profile loaded despite different phone
└── Settings applied from learned preferences
```

### Caregiver vs Patient Preferences

The same patient may have different callers (caregivers, family):

```typescript
// VoiceProfile has relationship field
{
  profileId: 'vp_123',
  patientId: 'patient_456',
  label: 'John Smith',
  relationship: 'patient',
  conversationPreferences: { preferredPace: 'slow', ... }
}

{
  profileId: 'vp_789',
  patientId: 'patient_456',  // Same patient!
  label: 'Mary Smith (Caregiver)',
  relationship: 'caregiver',
  conversationPreferences: { preferredPace: 'normal', ... }
}
```

When a call comes in, we identify the speaker (not just patient) and load their specific preferences.

### Outbound Call Pre-loading

For outbound calls (batch processor), preferences are pre-loaded into room metadata so they're available immediately at call start — no database lookup delay.

## TTS Cadence Matching — Deep Dive

### Current Implementation (Working)

The system calculates caller WPM and adjusts TTS speed dynamically:

**File:** `workers/livekit-agent.ts`

```typescript
// Calculate WPM from diarization segment
function calculateCallerWPM(wordCount: number, durationSeconds: number): number {
  if (durationSeconds < 0.5) return 0;
  return (wordCount / durationSeconds) * 60;
}

// WPM → TTS Speed mapping
function mapWPMToTTSSpeed(wpm: number): number {
  if (wpm < 110) return 0.75;      // Slow speaker
  if (wpm < 130) return 0.9;       // Relaxed
  if (wpm < 160) return 1.0;       // Normal
  if (wpm < 190) return 1.15;      // Fast
  return 1.3;                       // Very fast
}

// Rolling window of samples (last 5)
const MAX_WPM_SAMPLES = 5;
ttsSpeedState.callerWPMSamples.push(wpm);
if (ttsSpeedState.callerWPMSamples.length > MAX_WPM_SAMPLES) {
  ttsSpeedState.callerWPMSamples.shift();
}

// Calculate average
const avgWPM = samples.reduce((a, b) => a + b, 0) / samples.length;
ttsSpeedState.currentSpeed = mapWPMToTTSSpeed(avgWPM);
```

### WPM Categories

| Caller WPM | Category | Agent TTS Speed | Typical Age Group |
|------------|----------|-----------------|-------------------|
| < 110 | Slow | 0.75x | Elderly, cognitive |
| 110-130 | Relaxed | 0.9x | Older adults |
| 130-160 | Normal | 1.0x | Average adult |
| 160-190 | Fast | 1.15x | Younger, hurried |
| > 190 | Very Fast | 1.3x | Very rushed |

### TTS Provider Capabilities

**Cartesia (Primary):**
```typescript
new cartesia.TTS({
  model: 'sonic-2',
  voice: voiceId,
  speed: 1.0,  // Can be updated mid-stream
});

// Dynamic update
tts.updateOptions({ speed: newSpeed });
```

**Rime (Fallback):**
```typescript
new rime.TTS({
  model: 'mistv2',
  speedAlpha: 1.0,  // 0.5=slow, 1.0=normal, 2.0=fast
});
```

### Explicit Speed Requests

Users can override automatic matching:

```typescript
const SLOW_DOWN_PHRASES = [
  'speak slower', 'slow down', 'too fast',
  "can't understand", 'speak more slowly',
];

const SPEED_UP_PHRASES = [
  'speak faster', 'speed up', 'talk faster',
  'hurry up',
];

function detectSpeedRequest(transcript: string): 'slower' | 'faster' | null {
  const lower = transcript.toLowerCase();
  if (SLOW_DOWN_PHRASES.some(p => lower.includes(p))) return 'slower';
  if (SPEED_UP_PHRASES.some(p => lower.includes(p))) return 'faster';
  return null;
}

// When detected, override automatic matching
if (request === 'slower') {
  ttsSpeedState.forcedSpeedMultiplier = 0.7;  // Very slow
} else if (request === 'faster') {
  ttsSpeedState.forcedSpeedMultiplier = 1.3;  // Fast
}
```

### Beyond Speed: Full Cadence Matching

Speed is just one dimension. Full cadence matching includes:

| Dimension | Current | Enhancement |
|-----------|---------|-------------|
| Speed | ✅ Working | - |
| Pause length | ❌ Not implemented | Insert pauses between sentences |
| Intonation | ❌ Not implemented | Match energy level (calm vs animated) |
| Response length | ❌ Not implemented | Shorter responses for fast speakers |

#### Enhancement: Adaptive Pause Insertion

Slow speakers often have longer pauses. The agent should too:

```typescript
interface CadenceProfile {
  speed: number;           // TTS speed multiplier
  sentencePauseMs: number; // Pause between sentences
  paragraphPauseMs: number; // Pause between topics
  breathPauseMs: number;   // Brief pauses for naturalness
}

const CADENCE_PROFILES: Record<string, CadenceProfile> = {
  slow: {
    speed: 0.75,
    sentencePauseMs: 600,
    paragraphPauseMs: 1200,
    breathPauseMs: 200,
  },
  normal: {
    speed: 1.0,
    sentencePauseMs: 300,
    paragraphPauseMs: 600,
    breathPauseMs: 100,
  },
  fast: {
    speed: 1.15,
    sentencePauseMs: 150,
    paragraphPauseMs: 300,
    breathPauseMs: 50,
  },
};
```

#### Enhancement: Response Length Matching

Fast speakers may prefer concise responses:

```typescript
// Adjust LLM max_tokens based on caller pace
function getMaxTokensForPace(pace: 'slow' | 'normal' | 'fast'): number {
  switch (pace) {
    case 'slow':
      return 200;   // Allow longer, clearer explanations
    case 'normal':
      return 150;   // Standard
    case 'fast':
      return 100;   // Keep it brief
  }
}

// Or via system prompt adjustment
const paceInstruction = {
  slow: 'Speak clearly and thoroughly. Take your time explaining.',
  normal: 'Be conversational and clear.',
  fast: 'Be concise and direct. Get to the point quickly.',
};
```

### Real-time Adaptation Flow

```
CALLER SPEAKS → DIARIZATION → WPM CALCULATED → TTS SPEED UPDATED
                                    │
                                    ├── Segment 1: 95 WPM
                                    ├── Segment 2: 102 WPM
                                    ├── Segment 3: 88 WPM
                                    └── Rolling Avg: 95 WPM → Speed: 0.75x

AGENT RESPONDS → TTS SYNTHESIS @ 0.75x SPEED → AUDIO PLAYED
                       │
                       └── Optional: Insert pauses between sentences
```

### Feedback Loop

The system notes when cadence matching succeeds or fails:

| Signal | Interpretation |
|--------|----------------|
| User interrupts less | Cadence matching working |
| User says "perfect, thank you" | Positive feedback |
| User says "slow down" despite slow TTS | Needs even slower |
| Call completes smoothly | Cadence was appropriate |
| User asks to repeat | May need slower/clearer |

These signals feed back into preference learning for next call.

## Privacy Considerations

- Preferences are non-PII (no medical info, just pace metrics)
- Stored with patient consent (part of care coordination)
- Can be cleared on request
- Embeddings are anonymized vectors (not voice recordings)

## Dashboard UI

**File:** `voice-dashboard/.../CallDetailPage.tsx`

"Caller Preferences" card (visible when callerPrefs exist) showing:
- Pace badge (slow/normal/fast)
- Avg WPM
- TTS Speed multiplier
- Hesitation frequency (events/min)
- Confidence level (low/medium/high)
- Sample count (calls analyzed)
- "Needs Extra Time" indicator (ON/OFF)

Data source: extracted from `call.speakers` array, first speaker with `conversationPreferences?.confidence`.

## SDK Limitations & Workarounds

### What's Locked at Session Start

The LiveKit Agents SDK calls `session.start()` with configuration that cannot be changed during the call:

```typescript
const session = new voice.AgentSession({
  vad: sileroVAD,           // ❌ Locked: activationThreshold, minSilenceDuration
  stt: deepgramSTT,         // ❌ Locked: eotThreshold, eotTimeoutMs
  turnDetection: model,     // ❌ Locked: MultilingualModel or 'stt'
  voiceOptions: {
    minEndpointingDelay,    // ❌ Locked
    maxEndpointingDelay,    // ❌ Locked
    minInterruptionWords,   // ❌ Locked
  },
});
```

### What CAN Be Changed Mid-Call

| Component | Method | Use Case |
|-----------|--------|----------|
| TTS Speed | `tts.updateOptions({ speed })` | Match caller pace dynamically |
| Clear User Turn | `session.clearUserTurn()` | Cancel premature response when "let me think" detected |
| Agent Response | Custom delay before `session.say()` | Add pause before agent speaks |
| Interrupt Agent | `session.interrupt()` | Stop agent mid-speech if user starts talking |

### Strategy: Two-Layer Adaptation

**Layer 1: Initial Configuration** (from patient profile)
- Load optimal settings at call start
- Set turn detection params based on prior call history
- Slow speakers get: higher thresholds, longer timeouts
- Fast speakers get: lower thresholds, quicker response

**Layer 2: Real-time Adjustment** (during call)
- Detect hesitation markers → call `clearUserTurn()` to prevent premature response
- Track WPM → adjust TTS speed dynamically (already working)
- Add response delays when hesitation detected
- Learn patterns for next call

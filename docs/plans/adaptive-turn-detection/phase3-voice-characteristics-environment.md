# Phase 3 — Voice Characteristics, Environment Profile, Hesitation Classification

Extends the adaptive turn detection system with three new capabilities that enhance per-caller personalization.

## Overview

| Feature | What it adds | Stored on |
|---------|-------------|-----------|
| Voice Characteristics | Pitch (F0), loudness, pitch variability | `VoiceProfile.voiceCharacteristics` |
| Environment Profile | Multi-mode noise tracking, STT confidence | `VoiceProfile.environmentProfile` |
| Hesitation Classification | Distinguish filler-word vs cognitive hesitation | `ConversationPreferences.hesitationType` |

## Phase 3A: Audio Feature Extractor (new file)

**New file: `src/services/audio-features.service.ts`**

Lightweight real-time audio analysis running alongside existing DiarizedSTT.

### AudioFeatureExtractor class

- Processes `Int16Array` PCM frames (same format already flowing through livekit-agent)
- Extracts per-frame: **F0 via autocorrelation**, **RMS energy**, **ZCR**
- Accumulates per-call statistics: mean/stddev F0, mean RMS, mean ZCR, non-speech RMS
- Runs on every 3rd audio frame (~10/sec) to minimize CPU overhead

### F0 detection: custom autocorrelation

~50 lines of TypeScript, no new dependency. Algorithm:
1. 30ms analysis window (480 samples at 16kHz)
2. Hanning window applied
3. Normalized autocorrelation for lag range 50-500Hz (human voice)
4. Peak detection with 0.3 voicing threshold
5. F0 = sampleRate / bestLag

Sufficient for classifying into low/medium/high buckets — exact Hz precision not needed.

### Key exports

```typescript
class AudioFeatureExtractor {
  constructor(sampleRate: number = 16000);
  processFrame(samples: Int16Array): void;
  addSTTConfidence(confidence: number): void;
  computeVoiceCharacteristics(): { avgF0Hz, f0StdDev, pitchRange, pitchVariability, avgRMSEnergy, loudnessLevel, avgZCR };
  computeEnvironmentProfile(): { avgBackgroundNoise, typicalNoiseLevel, avgSTTConfidence };
  reset(): void;
}
```

## Phase 3B: Voice Characteristics

**File: `src/db/models/voice-profile.model.ts`**

New interface and schema on VoiceProfile:

```typescript
type PitchRange = 'low' | 'medium' | 'high';
type LoudnessLevel = 'quiet' | 'normal' | 'loud';
type PitchVariability = 'monotone' | 'moderate' | 'expressive';

interface IVoiceCharacteristics {
  avgF0Hz: number;                    // Fundamental frequency in Hz
  pitchRange: PitchRange;             // Classified
  f0StdDev: number;                   // Pitch variability raw value
  pitchVariability: PitchVariability;  // Classified
  avgRMSEnergy: number;               // Loudness (0-1)
  loudnessLevel: LoudnessLevel;       // Classified
  avgZCR: number;                     // Voice texture proxy
  sampleCount: number;
  confidence: PreferenceConfidence;
  updatedAt: Date;
}
```

Classification thresholds:
- **Pitch**: low < 150Hz, medium 150-250Hz, high > 250Hz (gender-neutral buckets)
- **Loudness**: quiet < 0.05 RMS, normal 0.05-0.15, loud > 0.15
- **Variability**: monotone < 20Hz stddev, moderate 20-50Hz, expressive > 50Hz

## Phase 3C: Environment Profile (multi-mode)

**File: `src/db/models/voice-profile.model.ts`**

Multi-mode tracking — stores up to 3 detected environment modes per caller, rather than a single average. This handles the reality that a caller may phone from their quiet home one day and a noisy car the next.

```typescript
type NoiseLevel = 'quiet' | 'moderate' | 'noisy';

interface IEnvironmentMode {
  noiseLevel: NoiseLevel;
  avgBackgroundNoise: number;      // RMS of non-speech frames (0-1)
  avgSTTConfidence: number;        // Proxy for audio quality
  callCount: number;               // How many calls matched this mode
  lastSeenAt: Date;
}

interface IEnvironmentProfile {
  modes: IEnvironmentMode[];       // Up to 3 detected modes
  dominantMode: NoiseLevel;        // Most frequent mode
  recommendAggressiveNC: boolean;  // true if any mode is 'noisy'
  sampleCount: number;
  confidence: PreferenceConfidence;
  updatedAt: Date;
}
```

### Mode detection algorithm

After each call, classify the call's noise level into quiet/moderate/noisy. Then:
1. Check if an existing mode is within threshold (e.g., noise RMS within ±0.03 of a mode's avg)
2. If yes: EMA-update that mode's values, increment callCount
3. If no and modes.length < 3: create new mode
4. If no and modes.length === 3: merge into nearest existing mode

`dominantMode` = the mode with the highest `callCount`. This tells adaptive-settings what to expect for the next call while keeping the detail of other modes available.

## Phase 3D: Hesitation Classification

**File: `src/agent/turn-detection/hesitation-detector.ts`**

```typescript
type HesitationType = 'habitual_filler' | 'cognitive' | 'mixed' | 'none';
```

The detector already tracks `fillerWordsDetected` and `thinkingPhrasesDetected` separately. Add:

1. `classifyHesitationType()` method using ratio:
   - fillerRatio > 0.7 → `habitual_filler` (teenager pattern)
   - fillerRatio < 0.3 → `cognitive` (elderly word-finding pattern)
   - else → `mixed`
   - total < 2 → `none`

2. Include `hesitationType` in `HesitationMetrics` return value

**File: `src/db/models/voice-profile.model.ts`**

Add to `IConversationPreferences`:
```typescript
hesitationType?: HesitationType;
fillerToThinkingRatio?: number;
```

## Phase 3E: Preference Learner Updates

**File: `src/agent/preference-learner.ts`**

### Extend CallMetrics

```typescript
interface CallMetrics {
  // existing fields...
  voiceCharacteristics?: { avgF0Hz, f0StdDev, avgRMSEnergy, avgZCR };
  environmentMetrics?: { avgBackgroundNoise, avgSTTConfidence };
}
```

### New learning functions (all use existing EMA pattern)

- `updateVoiceCharacteristics(current, callData)` → EMA update, reclassify pitch/loudness/variability
- `updateEnvironmentProfile(current, callData)` → multi-mode update (detect/merge modes)
- Hesitation type: classify from `fillerWordsDetected / thinkingPhrasesDetected` ratio, persist on ConversationPreferences

### Extend `collectCallMetrics()`

Add optional params for voiceCharacteristics and environmentMetrics from AudioFeatureExtractor.

## Phase 3F: Adaptive Settings Integration

**File: `src/agent/adaptive-settings.ts`**

### Extend AdaptiveCallSettings

```typescript
interface AdaptiveCallSettings {
  // existing fields...
  vadSensitivityAdjustment: number;       // 0-1, higher = more sensitive
  useAggressiveNC: boolean;                // Krisp mode hint
  minSilenceDurationOverride?: number;     // Seconds, for monotone speakers
  endpointingDelayAdjustment: number;      // Seconds to add/subtract
  voiceCharacteristics?: IVoiceCharacteristics;
  environmentProfile?: IEnvironmentProfile;
}
```

### Extend `calculateInitialSettings(prefs, voiceChars?, envProfile?)`

New logic:

| Condition | Adjustment |
|-----------|-----------|
| Environment dominant mode = `noisy` | `vadSensitivityAdjustment = 0.3`, `useAggressiveNC = true` |
| Environment dominant mode = `quiet` | `vadSensitivityAdjustment = 0.7` |
| Voice loudness = `quiet` | Boost VAD sensitivity +0.2 |
| Voice pitchVariability = `monotone` | `minSilenceDurationOverride = 1.5s` (harder to detect turn ends) |
| Hesitation type = `cognitive` | `endpointingDelayAdjustment = +1.5s`, force conservative turn detection |
| Hesitation type = `habitual_filler` | `endpointingDelayAdjustment = -0.5s` (fillers aren't real hesitations) |

### Extend `loadConversationPreferences()`

Pass `profile.voiceCharacteristics` and `profile.environmentProfile` to `calculateInitialSettings`.

## Phase 3G: livekit-agent Wiring

**File: `workers/livekit-agent.ts`**

1. **Init**: Create `AudioFeatureExtractor` alongside DiarizedSTT
2. **Audio frames**: Feed every 3rd frame to extractor (same audio frame handler that feeds DiarizedSTT)
3. **STT confidence**: Feed Deepgram confidence values to extractor from diarization events
4. **Call end**: Call `computeVoiceCharacteristics()` and `computeEnvironmentProfile()`, pass to `collectCallMetrics()`
5. **Call start**: Apply new adaptive settings fields (VAD sensitivity, NC mode, endpointing adjustments)

## Phase 3H: Batch Processor Update

**File: `workers/batch-processor.ts`**

Extend room metadata to include new adaptive settings fields for outbound call pre-loading.

## Files Changed (summary)

| File | Change |
|------|--------|
| `src/services/audio-features.service.ts` | **NEW** — AudioFeatureExtractor with F0 autocorrelation |
| `src/db/models/voice-profile.model.ts` | Add IVoiceCharacteristics, IEnvironmentProfile, IEnvironmentMode types + schemas; extend IConversationPreferences with hesitationType |
| `src/agent/turn-detection/hesitation-detector.ts` | Add HesitationType, classifyHesitationType(), extend HesitationMetrics |
| `src/agent/preference-learner.ts` | Extend CallMetrics; add updateVoiceCharacteristics(), updateEnvironmentProfile(); add hesitation classification to updateSpeakerPreferences() |
| `src/agent/adaptive-settings.ts` | Extend AdaptiveCallSettings and calculateInitialSettings() with VAD/NC/endpointing adjustments |
| `workers/livekit-agent.ts` | Wire AudioFeatureExtractor, collect features at call end, apply new settings at call start |
| `workers/batch-processor.ts` | Extend room metadata with new adaptive settings fields |
| `docs/plans/conversation-preference-baselines.md` | Update with voice characteristics and environment profile sections |

## Verification

1. **Unit test F0 estimator**: Generate sine waves at known frequencies (100Hz, 200Hz, 300Hz), verify classification into correct pitch buckets
2. **Unit test hesitation classifier**: Feed known filler-heavy and thinking-phrase-heavy metrics, verify correct HesitationType
3. **Unit test multi-mode environment**: Simulate calls from 2 different noise levels, verify 2 modes created and dominant mode correct
4. **Integration test**: Run agent locally against a test call, verify VoiceProfile gets voiceCharacteristics and environmentProfile populated after call ends
5. **Logging**: Check that adaptive-settings logs include new fields (vadSensitivityAdjustment, endpointingDelayAdjustment, etc.) for returning callers

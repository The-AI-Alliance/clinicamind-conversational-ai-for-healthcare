# Adaptive Turn Detection Plan

> **Status:** Phase 1 ✅ | Phase 2 ✅ | Phase 3 planned | Phase 4 future
> **Branch:** `feat/adaptive-turn-detection`
> **Depends on:** Turn Detection Improvements (completed)

---

## Prior Work: Static Adjustments (Completed)

Before implementing adaptive detection, we made static adjustments that significantly improved the experience:

**Branch:** `feat/turn-detection-improvements`

| Parameter | Before | After | Impact |
|-----------|--------|-------|--------|
| turnDetection | 'stt' | MultilingualModel() | Context-aware, understands "let me think" |
| eotThreshold | 0.65 | 0.75 | Requires more confidence before ending turn |
| eotTimeoutMs | 4000ms | 5000ms | Waits longer after speech |
| minSilenceDuration | 0.7s | 1.0s | Allows mid-sentence pauses |
| minEndpointingDelay | 0.5s | 1.0s | Minimum 1 second before responding |
| maxEndpointingDelay | 3.0s | 5.0s | Allows "let me check my calendar" pauses |

**Result:** Agent no longer interrupts during "Yes. I think it will... One moment. Let me check my calendar" — it waits appropriately.

**Key insight:** These static adjustments validate that turn detection tuning has a major impact. The adaptive system allows us to set optimal initial values per-patient rather than using one-size-fits-all defaults.

---

## Architecture Overview

```
PRIOR CALLS → PREFERENCES → CURRENT CALL → LEARNING
═══════════════════════════════════════════════════

┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ VoiceProfile│────▶│ Adaptive Settings│────▶│ Initial Session │
│ .preferences│     │ Calculator       │     │ Configuration   │
└─────────────┘     └──────────────────┘     └────────┬────────┘
                                                      │
                    ┌─────────────────────────────────┘
                    ▼ (During Call)
┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ Transcript  │────▶│ Hesitation       │────▶│ TTS Speed +     │
│ + Word      │     │ Detector +       │     │ Response Delays │
│ Timings     │     │ Response Pacer   │     │                 │
└─────────────┘     └──────────────────┘     └────────┬────────┘
                                                      │
                    ┌─────────────────────────────────┘
                    ▼ (Post-Call)
┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ Call Metrics│────▶│ Preference       │────▶│ Updated Profile │
│ WPM, Pauses │     │ Learner          │     │ Preferences     │
└─────────────┘     └──────────────────┘     └─────────────────┘
```

---

## Phase 1: Hesitation Detection — ✅ Completed

**Goal:** Prevent premature responses when user says "let me think."

> **Deep dive:** [`phase1-hesitation-detection.md`](./phase1-hesitation-detection.md) — detection strategies, code samples, edge cases, metrics

### What was built

**`src/agent/turn-detection/hesitation-detector.ts`** — `HesitationDetector` class

- Analyzes transcripts in real-time, returning a `HesitationResult` with `intent` (`thinking` | `uncertain` | `done`), `trigger`, and `confidence`
- Detects explicit thinking phrases ("let me think", "let me check", "one moment", etc.) at confidence 0.95
- Detects trailing patterns ("so...", "I mean...") at confidence 0.6
- Detects end-of-utterance filler words ("um", "uh") at confidence 0.5
- Tracks per-call `HesitationMetrics`: `thinkingPhrasesDetected`, `turnsCleared`, `fillerWordsDetected`, `trailingPatternsDetected`
- Validates transcripts using built-in transcript validator to avoid acting on partial/garbage transcripts

**Integration in `workers/livekit-agent.ts`:**

- On `UserInputTranscribed`, the detector is called and `session.clearUserTurn()` is invoked when a thinking phrase is detected — canceling premature agent responses
- Metrics are logged per call and fed into the preference learner

---

## Phase 2: Patient Profile Preferences — ✅ Completed

**Goal:** Load and save conversation preferences per speaker, adapting turn detection and TTS speed across calls.

> **Deep dive:** [`phase2-patient-profile-preferences.md`](./phase2-patient-profile-preferences.md) — data model, EMA learning, TTS cadence matching, cross-call identification, SDK workarounds

### What was built

**`src/db/models/voice-profile.model.ts`** — `IConversationPreferences` on VoiceProfile

- `preferredPace` (`slow` | `normal` | `fast`), `avgWPM`, `hesitationFrequency`, `needsExtraTime`, `preferredTTSSpeed`
- `sampleCount` and `confidence` (`low` | `medium` | `high`) for learning metadata

**`src/agent/adaptive-settings.ts`** — Settings calculator

- `loadConversationPreferences(phoneNumber?, patientId?)` — fetches from VoiceProfile or returns defaults
- `calculateInitialSettings(prefs)` — blends learned vs default settings based on confidence level (low = 30% learned, medium = 70%, high = 100%)
- `classifyPace(wpm)` — slow < 110, normal 110–160, fast > 160
- `wpmToOptimalTTSSpeed(wpm)` — maps WPM to TTS speed (0.75–1.3)
- Returns `AdaptiveCallSettings` with `initialTTSSpeed`, `conservativeTurnDetection`, `confidenceLevel`, `source`

**`src/agent/preference-learner.ts`** — Post-call learning

- `collectCallMetrics(wpmSamples, hesitationMetrics, finalTTSSpeed, forcedSpeedMultiplier, callDurationSeconds)` — packages raw call data
- `updateSpeakerPreferences(phoneNumber?, patientId?, metrics, callId)` — EMA-based update of VoiceProfile preferences
- Learning weight: `min(0.1, 1 / (sampleCount + 1))` — stabilizes with more samples
- Explicit speed requests ("slow down") weighted more heavily (min 0.3 weight)
- Confidence progression: 1 call = low, 2–4 = medium, 5+ = high

**`workers/livekit-agent.ts`** integration:

- Call start: loads adaptive settings, sets initial TTS speed and conservative turn detection flag
- Call end: collects metrics and updates speaker preferences
- Outbound calls: preferences pre-loaded via batch processor room metadata

**Dashboard UI** (`voice-dashboard/.../CallDetailPage.tsx`):

- "Caller Preferences" card showing pace badge, avg WPM, TTS speed, hesitation frequency, confidence level, sample count, and "needs extra time" indicator

### SDK Limitations & Workarounds

LiveKit session config (VAD thresholds, endpointing delays, turn detection model) is **locked at `session.start()`**. Adaptation works through two layers:

- **Layer 1 — Initial Configuration:** Load optimal settings from profile at call start (turn detection params, TTS speed)
- **Layer 2 — Real-time Adjustment:** `clearUserTurn()` on thinking phrases, dynamic TTS speed via `tts.updateOptions({ speed })`, response delays

---

## Phase 3: Voice Characteristics, Environment Profile, Hesitation Classification — Planned

**Goal:** Add audio-level features (pitch, loudness), multi-mode environment tracking, and hesitation type classification to improve per-caller adaptation.

> **Detailed design:** [`phase3-voice-characteristics-environment.md`](./phase3-voice-characteristics-environment.md)
> **Archetype baselines:** [`conversation-preference-baselines.md`](./conversation-preference-baselines.md)

### Overview

| Feature | What it adds | Stored on |
|---------|-------------|-----------|
| Voice Characteristics | Pitch (F0), loudness, pitch variability | `VoiceProfile.voiceCharacteristics` |
| Environment Profile | Multi-mode noise tracking, STT confidence | `VoiceProfile.environmentProfile` |
| Hesitation Classification | Distinguish filler-word vs cognitive hesitation | `ConversationPreferences.hesitationType` |

### 3A: Audio Feature Extractor

**New file: `src/services/audio-features.service.ts`**

- Processes `Int16Array` PCM frames alongside DiarizedSTT
- Extracts per-frame: F0 via autocorrelation, RMS energy, ZCR
- Custom F0 detection (~50 lines, no new dependency): 30ms Hanning-windowed autocorrelation over 50–500Hz range
- Runs on every 3rd frame (~10/sec) to minimize CPU
- Accumulates per-call statistics: mean/stddev F0, mean RMS, mean ZCR, non-speech RMS

### 3B: Voice Characteristics

**Extends `VoiceProfile`** with `IVoiceCharacteristics`:

- `avgF0Hz`, `pitchRange` (low/medium/high), `f0StdDev`, `pitchVariability` (monotone/moderate/expressive)
- `avgRMSEnergy`, `loudnessLevel` (quiet/normal/loud), `avgZCR`
- Classification thresholds: pitch low < 150Hz, medium 150–250Hz, high > 250Hz; loudness quiet < 0.05, normal 0.05–0.15, loud > 0.15; variability monotone < 20Hz stddev, moderate 20–50Hz, expressive > 50Hz

### 3C: Environment Profile (multi-mode)

**Extends `VoiceProfile`** with `IEnvironmentProfile`:

- Stores up to 3 detected environment modes (quiet/moderate/noisy) per caller
- After each call, classify noise level → match to existing mode or create new one
- `dominantMode` = mode with highest call count; drives next-call defaults
- `recommendAggressiveNC` = true if any mode is noisy

### 3D: Hesitation Classification

**Extends `HesitationDetector`** with `HesitationType`:

- `habitual_filler` — filler ratio > 0.7 (teenager pattern: lots of "um/uh", not processing delays)
- `cognitive` — filler ratio < 0.3 (elderly pattern: word-finding difficulty, long silences)
- `mixed` / `none`
- Persisted on `ConversationPreferences` as `hesitationType` and `fillerToThinkingRatio`

### 3E–F: Adaptive Settings Extensions

New settings driven by Phase 3 data:

| Condition | Adjustment |
|-----------|-----------|
| Environment dominant mode = noisy | VAD sensitivity 0.3, aggressive NC on |
| Environment dominant mode = quiet | VAD sensitivity 0.7 |
| Voice loudness = quiet | Boost VAD sensitivity +0.2 |
| Voice pitch variability = monotone | Min silence duration override 1.5s |
| Hesitation type = cognitive | Endpointing delay +1.5s, conservative turn detection |
| Hesitation type = habitual_filler | Endpointing delay −0.5s |

### 3G–H: Agent Wiring

- `livekit-agent.ts`: create `AudioFeatureExtractor`, feed audio frames, collect features at call end, apply new adaptive settings at call start
- `batch-processor.ts`: extend room metadata with new adaptive settings fields for outbound pre-loading

### Files Changed

| File | Change |
|------|--------|
| `src/services/audio-features.service.ts` | **NEW** — AudioFeatureExtractor |
| `src/db/models/voice-profile.model.ts` | Add IVoiceCharacteristics, IEnvironmentProfile, extend IConversationPreferences |
| `src/agent/turn-detection/hesitation-detector.ts` | Add HesitationType, classifyHesitationType() |
| `src/agent/preference-learner.ts` | Extend CallMetrics, add voice/environment update functions |
| `src/agent/adaptive-settings.ts` | Extend AdaptiveCallSettings with VAD/NC/endpointing adjustments |
| `workers/livekit-agent.ts` | Wire AudioFeatureExtractor, collect features, apply new settings |
| `workers/batch-processor.ts` | Extend room metadata with new adaptive settings |

### Verification

1. Unit test F0 estimator with sine waves at known frequencies
2. Unit test hesitation classifier with known filler-heavy vs thinking-phrase-heavy inputs
3. Unit test multi-mode environment with simulated calls from different noise levels
4. Integration test: verify VoiceProfile populated with voiceCharacteristics and environmentProfile after a call
5. Logging: confirm adaptive-settings logs include new fields for returning callers

---

## Phase 4: Crosstalk Handling & Cross-Call Intelligence — Future

**Goal:** Handle multi-speaker calls and advanced cross-call personalization.

> **Deep dive:** [`phase4-crosstalk-cross-call-intel.md`](./phase4-crosstalk-cross-call-intel.md) — crosstalk detection, deferred input queue, context merging, healthcare speaker authorization

### Crosstalk Handling

Healthcare calls frequently involve multiple speakers (patient + caregiver, family members, background voices). The system already detects multiple speakers via Deepgram diarization (up to 4 speakers).

**Planned capabilities:**

- **Crosstalk detection:** Classify events as `background_voice`, `simultaneous`, `speaker_switch`, or `handoff`
- **Primary speaker tracking:** Identify and track the primary speaker by word count dominance; only respond to primary speaker's turn endings
- **Deferred input queue:** Queue secondary speaker contributions (additions, corrections) and acknowledge them after primary speaker finishes
- **Context merging:** Merge secondary speaker input into LLM conversation context (e.g., caregiver mentioning additional symptoms)
- **Speaker handoff:** Detect explicit handoffs ("here, talk to them") and transfer primary speaker status

### Cross-Call Intelligence

- Voice embedding matching across phone numbers (same person, different phone)
- Caregiver vs patient preference separation (same patient, different callers)
- Negative signal learning ("I wasn't done talking", repeated interruptions)
- Dashboard preference management and override controls

### Healthcare Considerations

- Authorized speaker roles (who can confirm/cancel appointments)
- Cognitive impairment support (caregiver may need to help answer)
- Language barrier handling (family member translation)
- HIPAA: preferences are non-PII pace metrics, not medical info

*Not in current implementation scope — future enhancement.*

---

## Whitepaper

> **Briefing doc:** [`whitepaper-briefing.md`](./whitepaper-briefing.md) — competitive landscape, academic citations, market context, publishable angles

---

## Implementation Summary

| Phase | Focus | Status | Key Deliverable |
|-------|-------|--------|-----------------|
| Prior Work | Static turn detection tuning | ✅ Done | Higher thresholds, longer timeouts |
| Phase 1 | Hesitation Detection | ✅ Done | `clearUserTurn()` on "let me think" |
| Phase 2 | Patient Profile Preferences | ✅ Done | Load/save/learn preferences per speaker |
| Phase 3 | Voice Characteristics + Environment + Hesitation Classification | Planned | Audio features, multi-mode noise, filler vs cognitive distinction |
| Phase 4 | Crosstalk + Cross-Call Intel | Future | Multi-speaker handling, voice matching |

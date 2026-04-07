# Conversation Preference Baselines by Patient Archetype

Reference baselines for the adaptive turn detection system. These archetypes inform how `ConversationPreferences`, `VoiceCharacteristics`, and `EnvironmentProfile` values map to real-world caller behavior and what turn detection implications follow.

## Archetypes

### 1. Elderly Patient (80yo, cognitive decline)

**Conversation Preferences:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `preferredPace` | `slow` | Slower speech production, longer pauses between thoughts |
| `avgWPM` | 85-95 | Typical elderly with cognitive decline; normal adult is ~130-150 |
| `hesitationFrequency` | 3.0-5.0/min | Frequent mid-sentence pauses, trailing off, word-finding difficulty |
| `hesitationType` | `cognitive` | Hesitations are word-finding difficulty, not habitual fillers |
| `fillerToThinkingRatio` | 0.1-0.2 | Very few "um/uh" — mostly explicit thinking phrases and long silences |
| `needsExtraTime` | `true` | The system must not rush or cut them off |
| `preferredTTSSpeed` | 0.78-0.85 | Slower playback so they can process; closer to 0.75 floor for severe decline |
| `confidence` | Builds quickly | Likely a recurring caller (regular appointments) |

**Voice Characteristics:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `avgF0Hz` | 130-170 (M) / 180-220 (F) | Age-related pitch changes — male voices rise slightly, female voices drop |
| `pitchRange` | `low` to `medium` | Generally lower register due to age |
| `f0StdDev` | 10-20Hz | Lower variability — less expressive, more monotone delivery |
| `pitchVariability` | `monotone` | Flatter intonation, less vocal energy for emphasis |
| `avgRMSEnergy` | 0.03-0.06 | Quiet speaker — reduced lung capacity, softer voice |
| `loudnessLevel` | `quiet` | Speaks softly, may struggle to be heard over any background noise |
| `avgZCR` | Lower | Breathier voice quality common in elderly speakers |

**Environment Profile:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `dominantMode` | `quiet` | Usually calling from home, quiet environment |
| `modes` | 1 mode (quiet) | Rarely changes calling environment |
| `avgSTTConfidence` | 0.75-0.85 | Lower confidence due to soft/unclear speech, not noise |
| `recommendAggressiveNC` | `false` | Environment is quiet; the issue is speech clarity, not noise |

**Adaptive Settings Impact:**

| Setting | Value | Why |
|---------|-------|-----|
| `conservativeTurnDetection` | `true` | Cognitive hesitation + slow pace |
| `endpointingDelayAdjustment` | +1.5s | Cognitive hesitation type adds delay |
| `vadSensitivityAdjustment` | 0.7-0.9 | Quiet environment + quiet speaker = need high VAD sensitivity |
| `minSilenceDurationOverride` | 1.5s | Monotone pitch variability makes turn-end detection harder |
| `useAggressiveNC` | `false` | Quiet environment |

**Turn detection implications:** This is the hardest profile. Long silences (2-4s) are *thinking*, not end-of-turn. The agent needs max endpointing delay and should almost never interrupt. A 3-second pause from this caller means "I'm still going" — from a fast speaker it means "I'm done." The quiet voice and monotone delivery compound the difficulty — the system needs boosted VAD sensitivity to even detect their speech, and the flat intonation gives fewer prosodic cues for turn-ending.

---

### 2. Busy Soccer Mom (40yo, multitasking)

**Conversation Preferences:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `preferredPace` | `fast` | Talks quickly, wants to get through the call efficiently |
| `avgWPM` | 160-180 | Above average — she's rehearsed what she needs and rattles it off |
| `hesitationFrequency` | 0.2-0.5/min | Very few hesitations — she knows what she wants |
| `hesitationType` | `none` | Rarely hesitates at all |
| `fillerToThinkingRatio` | N/A | Too few hesitations to classify meaningfully |
| `needsExtraTime` | `false` | Opposite — she wants *less* time, get to the point |
| `preferredTTSSpeed` | 1.10-1.20 | She can process fast speech; slower feels tedious |
| `confidence` | Reaches `medium`+ quickly | Consistent speech pattern across calls |

**Voice Characteristics:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `avgF0Hz` | 200-260 | Normal female range, slightly elevated from stress/multitasking |
| `pitchRange` | `medium` to `high` | Typical adult female |
| `f0StdDev` | 40-60Hz | Expressive — uses pitch variation for emphasis and urgency |
| `pitchVariability` | `expressive` | Clear intonation changes signal turn boundaries well |
| `avgRMSEnergy` | 0.12-0.20 | Loud speaker — projecting over background noise |
| `loudnessLevel` | `normal` to `loud` | Speaks up to be heard over kids/environment |
| `avgZCR` | Medium-high | Clear, well-projected voice |

**Environment Profile:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `dominantMode` | `noisy` | Most calls happen during errands, driving, or with kids around |
| `modes` | 2-3 modes | `noisy` (car/store with kids), `moderate` (home with kids in background), occasional `quiet` (kids at school) |
| `avgSTTConfidence` | 0.70-0.80 | Lowered by background noise, not speech clarity |
| `recommendAggressiveNC` | `true` | Krisp helps significantly with kid voices and car noise |

**Adaptive Settings Impact:**

| Setting | Value | Why |
|---------|-------|-----|
| `conservativeTurnDetection` | `false` | Fast pace, no hesitation |
| `endpointingDelayAdjustment` | 0s | Normal — no hesitation pattern to compensate for |
| `vadSensitivityAdjustment` | 0.3 | Noisy dominant mode — reduce sensitivity to avoid false triggers from background |
| `minSilenceDurationOverride` | N/A | Expressive variability provides clear turn cues |
| `useAggressiveNC` | `true` | Noisy environments need aggressive Krisp |

**Turn detection implications:** The tricky part isn't her speech — it's the environment. She'll stop mid-sentence to yell "put your seatbelt on!" then resume. The system needs to distinguish between a genuine pause and a side conversation. Her expressive pitch variability is an advantage — falling intonation reliably signals turn-end. The multi-mode environment profile helps: when she calls from her quiet mode (kids at school), the system can relax VAD sensitivity.

---

### 3. Teenager / Young Adult (music/driving)

**Conversation Preferences:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `preferredPace` | `normal` | Normal-to-slightly-fast, but less consistent than the soccer mom |
| `avgWPM` | 140-160 | Normal range, bursts of fast speech mixed with filler |
| `hesitationFrequency` | 1.5-2.5/min | Lots of "like", "um", "uh" — filler words, not cognitive difficulty |
| `hesitationType` | `habitual_filler` | High filler-to-thinking ratio; these are verbal tics, not processing delays |
| `fillerToThinkingRatio` | 3.0-8.0 | Overwhelmingly filler words vs thinking phrases |
| `needsExtraTime` | `false` | Doesn't need extra time, just uses fillers as verbal punctuation |
| `preferredTTSSpeed` | 1.0-1.10 | Normal speed is fine; slightly faster is ok |
| `confidence` | Likely `low` | Probably not a frequent caller — fewer samples |

**Voice Characteristics:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `avgF0Hz` | 110-150 (M) / 200-280 (F) | Young voice — male voices still settling, female voices in normal range |
| `pitchRange` | `low` to `medium` (M) / `medium` to `high` (F) | Age-typical |
| `f0StdDev` | 30-50Hz | Moderate variability — casual speech patterns |
| `pitchVariability` | `moderate` | Neither monotone nor highly expressive |
| `avgRMSEnergy` | 0.08-0.14 | Normal volume |
| `loudnessLevel` | `normal` | Standard projection |
| `avgZCR` | Medium | Normal voice characteristics |

**Environment Profile:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `dominantMode` | `moderate` | Music playing, car noise, but usually not as chaotic as kids |
| `modes` | 2 modes | `moderate` (driving with music), `quiet` (at home) |
| `avgSTTConfidence` | 0.75-0.85 | Music bleeds in but is usually steady-state; Krisp handles it well |
| `recommendAggressiveNC` | `true` | Music is a consistent noise source that Krisp can filter effectively |

**Adaptive Settings Impact:**

| Setting | Value | Why |
|---------|-------|-----|
| `conservativeTurnDetection` | `false` | Normal pace, fillers are habitual not cognitive |
| `endpointingDelayAdjustment` | -0.5s | Habitual filler type — can be slightly more aggressive |
| `vadSensitivityAdjustment` | 0.5 | Moderate noise — default sensitivity |
| `minSilenceDurationOverride` | N/A | Moderate variability gives adequate turn cues |
| `useAggressiveNC` | `true` | Steady-state music/driving noise |

**Turn detection implications:** The hesitation frequency is high but the *nature* is different from the elderly patient. The `habitual_filler` classification means the system subtracts 0.5s from endpointing delay rather than adding time. "Um" and "like" are connective tissue, not processing delays. Background music is constant low-level noise that Krisp handles well. This caller might also give very short responses ("yeah", "sure", "idk") which are easy to miss.

---

### 4. Normal Adult (40-50s, baseline)

**Conversation Preferences:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `preferredPace` | `normal` | Standard conversational pace |
| `avgWPM` | 130-145 | Right in the average adult range |
| `hesitationFrequency` | 0.5-1.0/min | Occasional normal pauses |
| `hesitationType` | `mixed` or `none` | No dominant pattern |
| `fillerToThinkingRatio` | ~1.0 | Roughly balanced when present |
| `needsExtraTime` | `false` | Standard turn timing works |
| `preferredTTSSpeed` | 1.0 | Default speed |
| `confidence` | Varies | Depends on call frequency |

**Voice Characteristics:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `avgF0Hz` | 100-140 (M) / 190-240 (F) | Normal adult range |
| `pitchRange` | `low` to `medium` (M) / `medium` (F) | Age-typical |
| `f0StdDev` | 25-40Hz | Moderate — normal conversational expressiveness |
| `pitchVariability` | `moderate` | Standard intonation patterns |
| `avgRMSEnergy` | 0.08-0.14 | Normal volume |
| `loudnessLevel` | `normal` | Standard projection |
| `avgZCR` | Medium | Normal voice characteristics |

**Environment Profile:**

| Field | Value | Rationale |
|-------|-------|-----------|
| `dominantMode` | `quiet` | Usually calling from home or office |
| `modes` | 1-2 modes | `quiet` (home/office), occasional `moderate` (commute) |
| `avgSTTConfidence` | 0.85-0.95 | Good audio quality in typical conditions |
| `recommendAggressiveNC` | `false` | Quiet environment doesn't need it |

**Adaptive Settings Impact:**

| Setting | Value | Why |
|---------|-------|-----|
| `conservativeTurnDetection` | `false` (or `true` for healthcare default) | Standard — no flags triggered |
| `endpointingDelayAdjustment` | 0s | No adjustment needed |
| `vadSensitivityAdjustment` | 0.5-0.7 | Quiet environment, normal voice |
| `minSilenceDurationOverride` | N/A | Moderate variability provides clear turn cues |
| `useAggressiveNC` | `false` | Quiet environment |

**Turn detection implications:** This is the default the system is already tuned for. Standard endpointing delays, normal VAD thresholds. Everything works out of the box.

## How Features Interact Across Archetypes

### Quiet speaker + noisy environment (worst case)

Not represented above but possible: an elderly patient calling from a hospital waiting room. Quiet voice (`loudnessLevel: quiet`) combined with `dominantMode: noisy` creates a difficult signal-to-noise ratio. The system would need both `useAggressiveNC: true` (filter noise) and high `vadSensitivityAdjustment` (catch quiet speech) — these can conflict. In this case, Krisp NC is the first line of defense, and VAD sensitivity should be tuned *after* noise cancellation is applied.

### Expressive speaker + cognitive hesitation (rare)

A speaker with high `pitchVariability` (expressive) but `hesitationType: cognitive` — this would be someone who speaks expressively but occasionally has word-finding issues (early-stage cognitive decline). The expressiveness helps turn detection (clear prosodic cues) while the cognitive hesitation adds endpointing delay. The system handles this correctly because these are independent adjustments.

### Environment mode switching

The soccer mom's multi-mode profile means the system starts with her dominant mode's settings but could theoretically detect a mode switch early in the call (e.g., if first 10 seconds of audio have very low background noise, she's probably in her `quiet` mode today). This real-time mode detection is a future enhancement — for now, the dominant mode is used.

## Gaps Addressed by Phase 3

### Hesitation type (Phase 3D)

The `hesitationType` field distinguishes filler-word hesitations (`habitual_filler`) from cognitive hesitations (`cognitive`). This drives the `endpointingDelayAdjustment` — adding time for cognitive hesitators and subtracting for habitual fillers. The teenager's 2.5 hesitations/min no longer triggers conservative turn detection because the system knows they're just "um"s.

### Environment (Phase 3C)

Multi-mode environment tracking captures the soccer mom's 2-3 calling environments. The dominant mode drives VAD sensitivity and Krisp aggressiveness. Future enhancement: real-time mode detection from first few seconds of audio.

### Voice characteristics (Phase 3B)

Pitch, loudness, and variability add three new dimensions that directly affect turn detection:
- **Quiet speakers** need boosted VAD sensitivity
- **Monotone speakers** need longer silence thresholds (fewer prosodic turn-end cues)
- **Loud/expressive speakers** provide strong signals that make turn detection easier

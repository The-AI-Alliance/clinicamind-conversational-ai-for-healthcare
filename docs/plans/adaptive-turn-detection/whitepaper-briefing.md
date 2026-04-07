# Whitepaper Briefing: Adaptive Turn Detection for Healthcare Voice AI

> **Purpose:** Context document for Claude to help plan and draft a whitepaper on conversational AI for healthcare, based on learnings from the Clinica Mind voice engine.
>
> **How to use:** Provide this document alongside the other planning docs in `docs/plans/adaptive-turn-detection/` to give Claude full context on our approach, implementation, and the competitive landscape.

---

## Our System: What We Built

Clinica Mind's conversational AI engine handles real patient calls — appointment scheduling, prescription refills, care coordination — for healthcare practices. The caller population skews elderly, cognitively impaired, and hesitant. This is the hardest population for voice AI turn detection.

### The Core Problem

Standard turn detection (VAD + silence thresholds) fails catastrophically for healthcare callers:

- An 80-year-old with cognitive decline pauses for 3 seconds mid-sentence — that's **thinking**, not end-of-turn
- A caregiver in the room says "tell them about the dizziness" — the agent shouldn't respond to that
- A teenager says "um" every other word — those are verbal tics, not processing delays
- The same patient calls weekly — the system should remember they're a slow speaker

No existing framework solves these problems. Pipecat Smart Turn, LiveKit's MultilingualModel, Deepgram Flux, and Krisp's TT model all use **static, one-size-fits-all** approaches. None learn per-user. None distinguish habitual fillers from cognitive hesitation. None adapt across calls.

### What We Implemented (Phases 1–2, Production)

**Phase 1 — Hesitation Detection:**
- `HesitationDetector` class analyzing transcripts in real-time with three-tier confidence scoring (thinking phrases at 0.95, trailing patterns at 0.6, filler words at 0.5)
- `clearUserTurn()` pattern: when a thinking phrase like "let me check my calendar" is detected, cancel the pending agent response — effectively extending the turn without changing locked SDK parameters
- Transcript validation to prevent acting on STT artifacts or background noise

**Phase 2 — Cross-Call Preference Learning:**
- `ConversationPreferences` stored on `VoiceProfile` in MongoDB: avgWPM, hesitationFrequency, preferredPace, preferredTTSSpeed, needsExtraTime, confidence level
- Exponential moving average learning: weight = min(0.1, 1/(sampleCount+1)), stabilizing over ~10 calls
- Confidence-based blending: low confidence (1 call) = 30% learned / 70% defaults; high confidence (5+ calls) = 100% learned
- Explicit feedback boosting: when caller says "slow down", use minimum 0.3 weight instead of passive EMA weight
- Outbound call pre-loading: for known callers, preferences embedded in room metadata before the call starts — zero-lag personalization
- Dashboard UI showing per-caller preferences

**Real-time TTS Speed Matching (Production):**
- Diarization word-level timestamps → WPM calculation → rolling 5-sample average → TTS speed mapping (0.75x–1.3x)
- Dynamic mid-call updates via `tts.updateOptions({ speed })`
- 5-tier classification: slow (<110 WPM), relaxed (110–130), normal (130–160), fast (160–190), very fast (>190)

**Speaker Diarization Filtering (Production):**
- Deepgram diarization (up to 4 speakers) identifies primary vs secondary speakers
- Non-primary speaker utterances filtered via `clearUserTurn()` — prevents agent from responding to caregiver side conversations
- Only primary speaker feeds WPM calculation and hesitation metrics

### What We're Building Next (Phase 3, Planned)

**Audio Feature Extraction:**
- F0 (pitch) via autocorrelation — ~50 lines TypeScript, no dependency, classifies into low/medium/high buckets
- RMS energy for loudness (quiet/normal/loud)
- Pitch variability (monotone/moderate/expressive) — monotone speakers get longer silence thresholds because prosodic turn-end cues are weaker

**Multi-Mode Environment Profile:**
- Track up to 3 calling environments per caller (quiet home, noisy car, moderate office)
- Dominant mode drives next-call defaults (VAD sensitivity, noise cancellation aggressiveness)
- Handles the reality that a soccer mom calls from her car Monday and her quiet house Saturday

**Hesitation Type Classification:**
- `habitual_filler` (filler ratio > 0.7) — teenager saying "um" constantly, NOT a processing delay → subtract endpointing delay
- `cognitive` (filler ratio < 0.3) — elderly word-finding difficulty → add 1.5s endpointing delay
- This distinction is the key insight: same hesitation frequency, opposite turn detection implications

### Phase 4 (Future): Crosstalk & Cross-Call Intelligence

- Deferred input queue for secondary speakers (queue caregiver additions, acknowledge after primary speaker finishes)
- Context merging into LLM (caregiver mentions symptoms → agent incorporates them)
- Voice embedding matching across phone numbers
- Speaker handoff detection ("here, talk to them")

---

## The Competitive Landscape

### Turn Detection Approaches

| System | Approach | Adaptive? | Per-User Learning? | Healthcare Focus? |
|--------|----------|-----------|-------------------|-------------------|
| **Pipecat Smart Turn** | ML model on VAD pause, analyzes intonation + linguistic signals | No | No | No |
| **LiveKit MultilingualModel** | Qwen2.5-0.5B transformer, text-based, 4-turn context window | No | No | No |
| **Deepgram Flux** | Context-aware turn detection built into STT model | No | No | No |
| **Krisp TT Model** | Audio-only (no transcription), 6.1M params, continuous confidence score | No | No | No |
| **Clinica Mind** | Hesitation detection + clearUserTurn() + cross-call EMA learning + diarization filtering | **Yes** | **Yes** | **Yes** |

### Key Differentiators

1. **No one does per-user adaptive turn detection.** All frameworks use static models. We learn per caller.
2. **No one classifies hesitation types.** All treat fillers uniformly. We distinguish habitual (subtract delay) from cognitive (add delay).
3. **No one pre-loads preferences for outbound calls.** Cold-start is universal. We eliminate it for known callers.
4. **Healthcare-specific thresholds are undocumented.** Our 5-second maxEndpointingDelay and 0.75 eotThreshold are empirically tuned for elderly populations.

### Detailed Player Analysis

#### Daily.co / Pipecat

- **Smart Turn**: Open-source ML model, ~99% accuracy on English test data (Smart Turn v2). Analyzes intonation + linguistic signals during VAD pauses.
- **Smart Turn v3**: ~65ms inference on standard Pipecat Cloud instance. Three deployment options (Fal hosted, CoreML, PyTorch).
- **NVIDIA collaboration** (Jan 2025): AI Blueprint for Voice Agents with NVIDIA NIM.
- **Limitation**: Static model. No per-user adaptation. No hesitation classification. Acknowledges the "credit card number" problem (user pauses to look something up) but solves it with a general model, not per-user learning.
- **URLs**: [Smart Turn repo](https://github.com/pipecat-ai/smart-turn), [Smart Turn docs](https://docs.pipecat.ai/server/utilities/smart-turn), [Smart Turn v2 blog](https://www.daily.co/blog/smart-turn-v2-faster-inference-and-13-new-languages-for-voice-ai/)

#### LiveKit

- **MultilingualModel**: Based on Qwen2.5-0.5B-Instruct. ~400MB RAM, ~25ms inference. 14 languages. "Cuts voice AI interruptions 39%."
- **5 turn detection modes**: Turn Detector Model (recommended), Realtime Models, VAD Only, STT Endpointing, Manual.
- **Healthcare customers**: Assort Health (27M+ patient interactions, 90% inbound calls handled by AI), ScienceSoft HIPAA-compliant scheduler.
- **Notable gap**: Open GitHub issue (#3094) requesting audio-based turn detection. Current model is text-only — no prosodic features.
- **URLs**: [Turn detector docs](https://docs.livekit.io/agents/logic/turns/turn-detector/), [EOU blog](https://blog.livekit.io/improved-end-of-turn-model-cuts-voice-ai-interruptions-39/), [Assort Health](https://livekit.io/customers/assort-health)

#### Coval AI

- **What they do**: Simulation and evaluation platform for voice/chat agents. Y Combinator S24, $3.3M seed. Founded by former Waymo evaluation lead.
- **Persona simulation**: Simulate specific accents, interruption patterns, background noise, speaking styles.
- **Evaluation metrics**: Latency, audio-text sync, speech rate, word error rate, topic adherence, custom LLM-as-a-Judge.
- **Relevance**: Could validate our adaptive system against realistic healthcare personas (elderly, cognitive decline, heavy accent). No one has published healthcare-specific voice AI evaluation frameworks.
- **URLs**: [Voice AI benchmarks](https://www.coval.dev/blog/new-insights-expanding-our-voice-ai-stack-benchmarks-beyond-tts), [Evaluation guide](https://www.coval.dev/blog/evaluating-realtime-voice-to-voice-ai-agents-a-practical-guide)

#### Pyannote

- **Community-1**: Best open-source speaker diarization model. Significant improvements over v3.1 in speaker assignment and counting.
- **Precision-2 (commercial)**: 11.2% DER, best benchmark. Partnered with Gladia.
- **Scale**: 100K+ users, 30M downloads/month on HuggingFace.
- **Limitation**: Primarily batch/offline. Real-time diarization is better served by NVIDIA Streaming Sortformer or Speechmatics + LiveKit.
- **URLs**: [pyannoteAI](https://www.pyannote.ai/), [Community-1](https://www.pyannote.ai/blog/community-1), [GitHub](https://github.com/pyannote/pyannote-audio)

#### Deepgram

- **Flux**: Conversational speech recognition model with context-aware turn detection built into STT. Cuts agent response latency by 200–600ms. Reduces false interruptions ~30%.
- **Endpointing**: VAD-based, configurable in milliseconds. Known limitation: background noise prevents silence detection.
- **UtteranceEnd**: Analyzes word timing gaps, more robust than VAD in noise.
- **Open-source EOS heuristics**: Reference implementations combining API, Silero VAD, and custom heuristics.
- **URLs**: [Flux intro](https://deepgram.com/learn/introducing-flux-conversational-speech-recognition), [EOS heuristics](https://github.com/deepgram/deepgram-eos-heuristics)

#### Krisp

- **TT Model**: Audio-only (no transcription needed), 6.1M params, 65MB, CPU-optimized. Continuous confidence score (0–1). Handles backchannel detection.
- **v2**: Improved noise robustness. 1B+ minutes/month processed.
- **Included in VIVA SDK** at no additional charge.
- **URLs**: [Turn-taking blog](https://krisp.ai/blog/turn-taking-for-voice-ai/), [v2 blog](https://krisp.ai/blog/krisp-turn-taking-v2-voice-ai-viva-sdk/)

---

## Academic Research & Citations

### Turn-Taking in Conversational AI

- **"Turn-Taking Modelling in Conversational Systems: A Review"** (Dec 2025, MDPI Technologies) — Comprehensive review. Key finding: hesitation noise ("ah") is frequently misinterpreted by automated systems. Determining whether hesitation marks a new turn or filler remains **unresolved**. [Link](https://www.mdpi.com/2227-7080/13/12/591)

- **"Speculative End-Turn Detector for Efficient Speech Chatbot Assistant"** (Mar 2025, arXiv) — Released ETD dataset: 120K+ samples, 300+ hours of conversational data for end-turn detection training/evaluation. [Link](https://arxiv.org/html/2503.23439v1)

- **"A Survey of Recent Advances on Turn-taking Modeling"** (ACL IWSDS 2025). [Link](https://aclanthology.org/2025.iwsds-1.27.pdf)

- **Full-Duplex Spoken Dialogue Systems** (Tencent AI Lab, 2025) — Semantic VAD using ~0.5B parameter LLM fine-tuned to emit control tokens (Continue-Listening, Start-Speaking, etc.). [Link](https://medium.com/@brijeshrn/from-turn-taking-to-synchronous-dialogue-building-and-measuring-true-full-duplex-systems-794a07f3e59f)

### Prosody (F0/Pitch) for Turn Detection

- **"The Role of Prosodic and Lexical Cues in Turn-Taking"** (Jan 2025, arXiv) — Prosody alone achieves ~87–91% of clean speech accuracy for turn prediction. Future privacy-preserving models may rely on prosody only (no transcription). [Link](https://arxiv.org/html/2601.13835)

- **"Predicting Turn-Taking and Backchannel in Human-Machine Conversations"** (May 2025, arXiv) — Multimodal fusion (linguistic + acoustic + visual) with learned fusion weights outperforms single-modality. [Link](https://arxiv.org/html/2505.12654v1)

- **Established F0 findings**: Turn-yielding = rising/falling intonation + intensity decrease. Turn-holding = level F0 contours + higher intensity. Some research suggests loudness and duration are more reliable than F0 alone.

### Hesitation Classification

- **"Fillers and Hesitations in English Majors' Spontaneous Speech"** (2025) — Three filler roles: cognitive-functional (time for formulation), turn-maintaining (signaling intention to continue), pragmatic/interpersonal (softening). [Link](http://www.issplc.com/upload/pdf/2025/07/16Fillers%20and%20Hesitations%20in%20English%20Majors%E2%80%99%20Spontaneous%20Speech.pdf)

- **Habitual vs. cognitive disfluency** (psycholinguistic research, PMC) — Repeats occur with difficult material in production. Fillers associated with conceptual difficulties. Silent pauses related to lexical/phonological difficulties. Some filler use is habitual, not cognitive. [Link](https://pmc.ncbi.nlm.nih.gov/articles/PMC4203439/)

- **"The Impact of Pause and Filler Words Encoding on Dementia Detection"** (Jun 2024, Preprints.org) — DNNs using pause/filler encoding achieve 87% accuracy for dementia detection. [Link](https://www.preprints.org/manuscript/202406.0665/v1)

- **"Correlations Between Cognitive Pause Patterns"** (BYU Scholars Archive) — Longer speech pauses indicate higher-level cognitive processes. Atypical cognitive pauses prevalent in aphasia. [Link](https://scholarsarchive.byu.edu/cgi/viewcontent.cgi?article=10604&context=etd)

### Voice AI for Elderly & Cognitive Decline

- **"Utility of AI-based conversation voice analysis for detecting cognitive decline"** (PLOS One, Jun 2025) — Voice-based AI screening model. 263 patients, MMSE-labeled data. [Link](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0325177)

- **"Explainable cognitive decline detection in free dialogues"** (Applied Intelligence, Aug 2024) — LLM feature extraction + specialized ML classifier for cognitive decline detection. [Link](https://link.springer.com/article/10.1007/s10489-024-05808-0)

- **"Conversational Agents for Older Adults' Health: A Systematic Literature Review"** (arXiv, Mar 2025) — 72 articles reviewed. Mixed effects. Low acceptance, privacy/usability concerns. [Link](https://arxiv.org/html/2503.23153v1)

- **"Designing Conversational AI for Aging"** (CHI 2025) — Key tensions: what "human-like" means for aging users, personalization vs. privacy, adapting to cognitive/physical decline. [Link](https://dl.acm.org/doi/10.1145/3706598.3713578)

- **"Understanding older people's voice interactions with smart voice assistants"** (PMC, 2024) — Speech repetitions from cognitive decline challenge speech processing. SVA providers must adapt AI algorithms to accommodate changing speech patterns. [Link](https://pmc.ncbi.nlm.nih.gov/articles/PMC11135128/)

### Multi-Speaker / Diarization

- **"Survey of end-to-end multi-speaker ASR for monaural audio"** (2025, ScienceDirect) — Overlapping speech remains one of the hardest problems; recent models achieve >70% separation accuracy. [Link](https://www.sciencedirect.com/science/article/pii/S0885230825001500)

- **NVIDIA Streaming Sortformer** (2025) — Real-time frame-level diarization, tracks up to 4 simultaneous speakers with millisecond precision. [Link](https://developer.nvidia.com/blog/identify-speakers-in-meetings-calls-and-voice-apps-in-real-time-with-nvidia-streaming-sortformer/)

- **Hybrid Diarization Pipeline** (Springer, 2025) — Modular pipeline: Pyannote for segmentation, ECAPA-TDNN for embedding, SA-EEND for speaker assignment. [Link](https://link.springer.com/10.1007/978-3-032-06665-7_45)

---

## Market Context

### Market Size

- **AI Voice Agents in Healthcare**: $468M (2024) → $3.18B by 2030 (37.79% CAGR). Source: Grand View Research.
- **Conversational AI in Healthcare**: $13.68B (2024) → $106.67B by 2033 (25.71% CAGR). Patient engagement = 29.51% revenue share.
- **NLP accuracy in healthcare speech**: 92% in 2024 (up from 85%).

### Industry Predictions

- **Gartner Hype Cycle 2025**: By 2028, 30% of large health systems will use AI agents for scheduling, revenue cycle, supply chain.
- **McKinsey**: AI automation can reduce administrative work by up to 70%. Public confidence in AI providers slipped from 61% (2019) to 53% (2024).

### Operational Impact

- Healthcare facilities using AI voice assistants: 40% faster discharge times, 20% reduction in readmissions (Journal of Healthcare Management, 2024).
- 40%+ of enterprises using ASR also incorporate diarization.
- Assort Health (on LiveKit): 27M+ patient interactions, 90% inbound calls handled by AI, 4.3/5 satisfaction.

---

## Key Research Gaps We Address

These are the gaps no existing system or published research fills — our whitepaper territory:

### 1. Per-User Adaptive Turn Detection
**Gap**: All production systems use static models. No framework dynamically learns a specific user's hesitation patterns or adjusts thresholds based on observed behavior.
**Our contribution**: EMA-based cross-call preference learning with confidence-based blending. Preferences persist on VoiceProfile and improve with each call.

### 2. Hesitation Type Classification in Production
**Gap**: Academic research clearly distinguishes habitual fillers from cognitive hesitation (see PMC 4203439), but no production voice agent implements this distinction. All treat fillers uniformly.
**Our contribution**: `HesitationType` classification (`habitual_filler` vs `cognitive`) with opposite turn detection implications — subtract delay for habitual, add 1.5s for cognitive.

### 3. Healthcare-Specific Voice AI Evaluation
**Gap**: Coval can simulate personas, but no published healthcare-specific evaluation frameworks exist for elderly, cognitively impaired, or hesitant speakers.
**Our contribution**: Archetype baselines (elderly with cognitive decline, busy parent, teenager, normal adult) with specific WPM, hesitation, pitch, and environment profiles. Empirically tuned thresholds.

### 4. Application-Layer Turn Extension
**Gap**: LiveKit, Pipecat, and others lock turn detection parameters at session start. No documented workaround for mid-call adaptation.
**Our contribution**: `clearUserTurn()` pattern — detect hesitation via transcript analysis, cancel pending agent response, effectively extending the turn without modifying locked VAD/endpointing config.

### 5. Multi-Mode Environment Profiling
**Gap**: No system tracks that the same caller phones from different environments (quiet home, noisy car) and adjusts accordingly.
**Our contribution**: Up to 3 environment modes per caller with dominant mode driving VAD/NC settings. (Phase 3, planned.)

### 6. Prosodic Features for Turn Detection Augmentation
**Gap**: LiveKit's turn detector is text-only (open issue #3094 for audio-based support). Krisp's is audio-only but proprietary. No open production system combines both.
**Our contribution**: F0 autocorrelation + RMS energy + pitch variability as augmentation signals. Monotone speakers get longer silence thresholds. (Phase 3, planned.)

---

## Publishable Angles

Potential whitepaper angles, ranked by novelty and impact:

### A. "Adaptive Turn Detection for Healthcare Voice AI: Per-Patient Learning in Production"
**Focus**: The full system — hesitation detection, cross-call EMA learning, confidence blending, diarization filtering. The argument that static turn detection is fundamentally broken for healthcare populations.

### B. "Habitual Filler vs. Cognitive Hesitation: Why One-Size-Fits-All Turn Detection Fails"
**Focus**: The hesitation classification insight. Same hesitation frequency, opposite implications. Academic backing from psycholinguistics. Production implementation.

### C. "Beyond Cold Start: Cross-Call Preference Learning for Voice Agents"
**Focus**: The EMA learning algorithm, confidence-based blending, outbound pre-loading. Cold-start is the universal assumption; we break it.

### D. "Voice AI for Aging Populations: Turn Detection Challenges and Solutions"
**Focus**: The elderly archetype deep dive. 3-second pauses that mean "still thinking." Quiet voices that need boosted VAD. Monotone delivery with fewer prosodic cues. The hardest profile.

### E. "Real-Time Cadence Matching: Diarization-Driven TTS Speed Adaptation"
**Focus**: The WPM→TTS pipeline. Using speaker diarization timestamps for real-time speaking rate calculation and dynamic TTS speed matching. The rolling window approach.

---

## Companion Documents

These docs contain the full technical detail for each phase:

| Document | Content |
|----------|---------|
| [`README.md`](./README.md) | Main plan — status overview, architecture, phase summaries |
| [`phase1-hesitation-detection.md`](./phase1-hesitation-detection.md) | Detection strategies, code samples, edge cases, clearUserTurn() mechanism |
| [`phase2-patient-profile-preferences.md`](./phase2-patient-profile-preferences.md) | Data model, EMA learning, TTS cadence matching, SDK workarounds, dashboard |
| [`phase3-voice-characteristics-environment.md`](./phase3-voice-characteristics-environment.md) | Audio feature extractor, F0 autocorrelation, multi-mode environment, hesitation classification |
| [`phase4-crosstalk-cross-call-intel.md`](./phase4-crosstalk-cross-call-intel.md) | Crosstalk detection, deferred input queue, context merging, healthcare authorization |
| [`conversation-preference-baselines.md`](./conversation-preference-baselines.md) | Archetype baselines — elderly, soccer mom, teenager, normal adult |

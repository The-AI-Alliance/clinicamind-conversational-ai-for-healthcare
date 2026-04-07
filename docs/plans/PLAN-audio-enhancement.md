# Audio Enhancement Plan: FFmpeg Post-Processing + Real-time Normalization

> **Status:** Planning
> **Created:** 2026-01-31
> **Updated:** 2026-01-31
> **Recommended Path:** Replace Krisp with AI-Coustics (solves root cause)

## Problem Statement

Audio from Krisp noise cancellation is often muted, especially with Bluetooth headsets (AirPods). This impacts:
1. **STT accuracy** - Quiet/muted audio leads to transcription errors
2. **Playback quality** - Recordings are hard to hear for analysis/self-correction

---

## AI-Coustics Evaluation (Recommended Solution)

### Why AI-Coustics Solves Our Problem

The core issue with Krisp is fundamental to its approach:
> "Krisp's approach is **purely subtractive**, filtering out unwanted sound but often **flattening or dulling the voice** in the process."

AI-Coustics takes a different approach:
> "AI-Coustics models go beyond simple noise suppression – they **reconstruct and restore the natural timbre and clarity** of speech, resulting in more intelligible and lifelike audio."

This directly addresses our muted audio problem.

### AI-Coustics vs Krisp Comparison

| Aspect | Krisp | AI-Coustics |
|--------|-------|-------------|
| **Approach** | Subtractive (removes noise, dulls voice) | Reconstructive (restores natural speech) |
| **Optimized for** | Human-to-human conference calls | Voice agents, STT, transcription |
| **Audio quality** | Can flatten/mute quiet voices | Preserves volume and timbre |
| **Low SNR environments** | Struggles | Excels |
| **Bluetooth/AirPods** | Known muting issues | Better handling of quiet input |
| **STT optimization** | Not optimized | Purpose-built Quail STT model |
| **VAD** | N/A | Quail VAD outperforms Silero |
| **Latency** | Sub-20ms (basic NC) | <10ms |
| **WER improvement** | Can harm STT (removes phonetic info) | Up to 30% WER reduction |

### AI-Coustics Models

| Model | Purpose | Use Case |
|-------|---------|----------|
| **Quail** | Real-time speech enhancement | Live calls, optimized for STT/VAD |
| **Quail STT** | Ultra-light, STT-optimized | Preprocessing before Deepgram |
| **Quail VAD** | Voice activity detection | Replace Silero VAD |
| **Finch 2** | Studio-quality enhancement | Post-recording processing |
| **Lark 2** | Repair distorted audio | Restore damaged recordings |

### Technical Specifications

- **Latency:** <10ms real-time processing
- **Sample rates:** Up to 48kHz
- **Platforms:** Node.js, Python, Rust, C++, WebAssembly
- **Node.js package:** `@ai-coustics/aic-sdk`
- **License:** Requires key from developers.ai-coustics.io

### Pricing (SDK)

| Tier | Minutes | Price/min | Features |
|------|---------|-----------|----------|
| Starter | 1,000 | $0.10 | API keys, webhooks |
| Standard | 100,000 | $0.0015 | Real-time 20-40ms, Discord support |
| Pro | 300,000 | $0.00135 | Priority email support |
| Business | 500,000 | $0.0012 | Dedicated Slack channel |
| Enterprise | 1,000,000+ | Contact | Custom evaluations, volume discounts |

**Cost comparison for 100k minutes/month:**
- AI-Coustics: ~$150/month
- Krisp: Varies by plan (typically more expensive for SDK)

### Integration Path

AI-Coustics mentions native support for "LiveKit, PipeCat, and WebRTC" in their docs.

**Option A: Replace Krisp in inputOptions**
```typescript
// Current (Krisp)
await session.start({
  inputOptions: {
    noiseCancellation: krispOptions,
  }
});

// Target (AI-Coustics) - if LiveKit plugin exists
await session.start({
  inputOptions: {
    noiseCancellation: aiCousticsOptions,
  }
});
```

**Option B: Process in audioFrame handler**
```typescript
import { AicSdk } from '@ai-coustics/aic-sdk';

const aicSdk = new AicSdk({ licenseKey: process.env.AIC_LICENSE_KEY });
const enhancer = aicSdk.createEnhancer({ model: 'quail', sampleRate: 16000 });

audioTrack.on('audioFrame', async (frame) => {
  const samples = frame.data as Int16Array;
  const enhanced = await enhancer.process(samples);
  diarizedSTT.pushAudio(enhanced);
});
```

### Benchmark Results (from AI-Coustics)

Testing across Deepgram, Cartesia, Gladia, AssemblyAI, ElevenLabs:
- **Raw noisy audio:** Baseline WER
- **Krisp preprocessed:** Often *worse* than raw (removes phonetic info)
- **Quail STT preprocessed:** Up to 30% WER improvement
- **Best gains:** Low SNR, reverberant rooms, variable accents, low-quality mics

> "Perceptual de-noisers often harm transcription by removing noise but also the subtle phonetic information STT/ASR models need."

### Quail VAD vs Silero VAD

AI-Coustics tested against Silero VAD (which we currently use):
- Silero failed to detect speech reliably in: construction sites, background music, train stations
- AI-Coustics VAD: Accurate detection across all conditions
- Better F1 Score and Balanced Accuracy on MSDWild dataset

### Recommendation

**Replace Krisp with AI-Coustics Quail model.** This:
1. Solves the muted audio problem at the source
2. Improves STT accuracy (up to 30% WER reduction)
3. Potentially replaces Silero VAD with better alternative
4. Costs ~$150/month at 100k minutes

**If AI-Coustics works well:**
- FFmpeg post-processing becomes optional (archival enhancement only)
- Real-time normalization unnecessary

**Sources:**
- [AI-Coustics vs Krisp Comparison](https://ai-coustics.com/2025/11/10/comparing-krisp-and-ai-coustics-real-time-audio-enhancement-which-is-best-for-you/)
- [Quail STT Benchmarks](https://ai-coustics.com/2025/11/20/quail-stt-asr-transcription/)
- [Quail VAD Model](https://ai-coustics.com/2025/11/12/introducing-the-quail-vad-model-robust-voice-activity-detection-for-real-time-audio/)
- [SDK Documentation](https://ai-coustics.com/sdk/)
- [Pricing](https://ai-coustics.com/pricing/)
- [GitHub](https://github.com/ai-coustics)
- [npm Package](https://www.npmjs.com/package/@ai-coustics/aic-sdk)

---

## Architecture Constraints

### What We CAN Modify
- `audioFrame` handler (line 1783-1803) - enhances audio before diarization
- Post-recording hook (line 2001) - process recordings after call ends
- Storage service - download/upload enhanced versions

### What We CANNOT Easily Modify
- **Main STT pipeline** - Encapsulated inside LiveKit `AgentSession`
- Krisp operates internally before we see the audio
- Audio between Krisp → AgentSession STT is not exposed

---

## Solution: Two-Part Approach

### Part 1: Post-Recording Enhancement (FFmpeg)
**Goal:** High-quality playback for analysis and self-correction

**Flow:**
```
Call ends → stopRecording() → Download OGG from MinIO
    → FFmpeg processing → Upload enhanced version → Update MongoDB
```

**FFmpeg Filter Chain for Voice:**
```bash
ffmpeg -i input.ogg \
  -af "highpass=f=80, \
       lowpass=f=8000, \
       acompressor=threshold=-20dB:ratio=4:attack=5:release=50, \
       loudnorm=I=-16:TP=-1.5:LRA=11, \
       equalizer=f=3000:t=h:w=500:g=2" \
  -c:a libopus -b:a 64k output_enhanced.ogg
```

| Filter | Purpose |
|--------|---------|
| `highpass=f=80` | Remove low-frequency rumble |
| `lowpass=f=8000` | Telephony bandwidth (cleaner) |
| `acompressor` | Bring up quiet parts, control peaks |
| `loudnorm` | EBU R128 normalization to -16 LUFS |
| `equalizer=f=3000` | Boost presence/clarity |

### Part 2: Real-time Audio Normalization
**Goal:** Improve diarization accuracy (and potentially STT if we extend)

**Location:** `audioFrame` handler at line 1787-1798

**Approach:** Apply fast normalization to Int16Array samples before `diarizedSTT.pushAudio()`

```typescript
// Simple RMS normalization for real-time processing
function normalizeAudio(samples: Int16Array, targetRMS: number = 8000): Int16Array {
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSquares += samples[i] * samples[i];
  }
  const currentRMS = Math.sqrt(sumSquares / samples.length);

  if (currentRMS < 100) return samples; // Too quiet, likely silence

  const gain = Math.min(targetRMS / currentRMS, 4.0); // Cap at 4x gain
  const normalized = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    normalized[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain)));
  }
  return normalized;
}
```

---

## Decisions

| Decision | Choice |
|----------|--------|
| Storage strategy | Store both (original + enhanced) |
| Processing trigger | Async background queue |
| Loudness target | -16 LUFS (broadcast standard) |

---

## Implementation Plan

### Phase 1: FFmpeg Post-Processing (Priority)

#### 1.1 Add Dependencies
```bash
pnpm add fluent-ffmpeg @ffmpeg-installer/ffmpeg
pnpm add -D @types/fluent-ffmpeg
```

#### 1.2 Create Audio Processor Module
**File:** `src/recording/audio-processor.ts`

- `enhanceRecording(inputKey: string, callId: string): Promise<string>` - Main entry point
- Download from MinIO → Process with FFmpeg → Upload enhanced → Return new key
- Use temp directory for intermediate files
- Clean up temp files after processing
- Target: -16 LUFS with EBU R128 loudnorm

#### 1.3 Create Background Processing Queue
**File:** `src/recording/audio-queue.ts`

```typescript
const QUEUE_KEY = 'audio:enhance:queue';

export interface AudioEnhanceJob {
  callId: string;
  originalPath: string;
  createdAt: number;
}

export async function queueAudioEnhancement(job: AudioEnhanceJob): Promise<void> {
  await redis.lpush(QUEUE_KEY, JSON.stringify(job));
}

export async function dequeueAudioEnhancement(): Promise<AudioEnhanceJob | null> {
  const job = await redis.rpop(QUEUE_KEY);
  return job ? JSON.parse(job) : null;
}
```

#### 1.4 Create Audio Enhancement Worker
**File:** `workers/audio-processor.ts`

- Polls Redis queue for enhancement jobs
- Processes recordings with FFmpeg
- Updates MongoDB with enhanced URL
- Handles retries on failure (max 3 attempts)
- Runs as separate process alongside livekit-agent

```typescript
// Worker loop
async function processQueue() {
  while (true) {
    const job = await dequeueAudioEnhancement();
    if (job) {
      try {
        const enhancedPath = await enhanceRecording(job.originalPath, job.callId);
        await updateCallEnhancedUrl(job.callId, enhancedPath);
        logger.info({ callId: job.callId }, 'Audio enhancement complete');
      } catch (error) {
        logger.error({ error, callId: job.callId }, 'Audio enhancement failed');
        // Optionally re-queue with retry count
      }
    } else {
      await sleep(1000); // Poll interval
    }
  }
}
```

#### 1.5 Hook into Call Shutdown (Queue Job)
**File:** `workers/livekit-agent.ts` (after line 2008)

```typescript
// After recording stops successfully
if (stoppedRecording && stoppedRecording.status !== 'failed') {
  audioUrl = stoppedRecording.filePath;

  // Queue audio enhancement (non-blocking)
  try {
    await queueAudioEnhancement({
      callId,
      originalPath: audioUrl,
      createdAt: Date.now(),
    });
    logger.info({ callId, audioUrl }, 'Audio enhancement queued');
  } catch (error) {
    logger.warn({ error, callId }, 'Failed to queue audio enhancement');
  }
}
```

#### 1.6 Update Call Model
**File:** `src/db/models/call.model.ts`

Add field for enhanced recording URL:
```typescript
audioUrl?: string;          // Original recording
audioUrlEnhanced?: string;  // Post-processed (populated async by worker)
```

#### 1.7 Add npm Script
**File:** `package.json`

```json
"audio:processor": "tsx workers/audio-processor.ts",
"audio:processor:dev": "tsx watch workers/audio-processor.ts"
```

### Phase 2: Real-time Normalization

#### 2.1 Create Audio Utilities Module
**File:** `src/audio/normalization.ts`

- `normalizeInt16Array(samples: Int16Array, targetRMS?: number): Int16Array`
- Fast, low-latency implementation
- Adaptive gain with peak limiting

#### 2.2 Integrate into audioFrame Handler
**File:** `workers/livekit-agent.ts` (line 1787-1798)

```typescript
audioTrack.on('audioFrame', (frame: any) => {
  const samples = frame.data as Int16Array;
  if (samples && samples.length > 0 && diarizedSTT) {
    const normalizedSamples = normalizeAudio(samples);
    diarizedSTT.pushAudio(normalizedSamples);
  }
});
```

### Phase 3: Extend to Main STT (Future/Complex)

This would require either:
1. Creating a custom STT wrapper that wraps Deepgram but normalizes audio first
2. Modifying how AgentSession is configured to use our custom STT
3. Contributing to LiveKit agents-js SDK to support audio processors

**Recommendation:** Defer to Phase 3 and evaluate after Phase 1 & 2 results.

---

## Files to Modify

| File | Changes |
|------|---------|
| `package.json` | Add fluent-ffmpeg, @ffmpeg-installer/ffmpeg, npm scripts |
| `src/recording/audio-processor.ts` | New - FFmpeg processing logic |
| `src/recording/audio-queue.ts` | New - Redis queue for async jobs |
| `workers/audio-processor.ts` | New - Background worker process |
| `src/audio/normalization.ts` | New - Real-time normalization utils |
| `workers/livekit-agent.ts` | Queue enhancement job + real-time normalization |
| `src/db/models/call.model.ts` | Add audioUrlEnhanced field |
| `src/db/call.service.ts` | Add updateCallEnhancedUrl() function |

---

## Verification

### Post-Recording Enhancement
1. Start the audio processor worker: `pnpm audio:processor:dev`
2. Make a test call with quiet audio (AirPods, quiet voice)
3. Check Redis queue is processing: `redis-cli llen audio:enhance:queue`
4. Check MinIO for both original and enhanced recordings
5. Compare playback quality - enhanced should be louder/clearer
6. Verify MongoDB has both `audioUrl` and `audioUrlEnhanced`

### Real-time Normalization
1. Enable verbose logging for diarization
2. Make test call with varying volume levels
3. Verify diarization speaker detection remains accurate
4. Monitor for any audio artifacts or distortion

### Commands
```bash
# Run the agent
pnpm agent:livekit:dev

# Run audio processor (separate terminal)
pnpm audio:processor:dev

# Check queue status
redis-cli llen audio:enhance:queue

# Check recordings in MinIO
mc ls local/recordings/

# Compare audio files
ffprobe -show_streams original.ogg
ffprobe -show_streams enhanced.ogg

# Check loudness levels
ffmpeg -i enhanced.ogg -af loudnorm=print_format=json -f null - 2>&1 | grep -A20 "Parsed_loudnorm"
```

---

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Worker dies mid-processing | Job stays in queue, re-process on restart. Add dead-letter queue for repeated failures. |
| FFmpeg binary not available in Docker | Use @ffmpeg-installer/ffmpeg or install in Dockerfile |
| Over-normalization causes distortion | Cap gain via loudnorm True Peak (-1.5 dB), use acompressor |
| Real-time normalization adds latency | Keep algorithm simple, O(n) single pass |
| Queue grows unbounded | Monitor queue length, alert if > 100 jobs |
| Enhanced file naming collisions | Use deterministic naming: `{callId}/enhanced_{timestamp}.ogg` |

---

## Next Steps

### Recommended Path: AI-Coustics Integration

1. **Get AI-Coustics license key** from developers.ai-coustics.io
2. **Install SDK:** `pnpm add @ai-coustics/aic-sdk`
3. **Prototype integration** in audioFrame handler (Option B above)
4. **Test with AirPods/Bluetooth** - verify muted audio issue is resolved
5. **Benchmark STT accuracy** - compare WER before/after
6. **Evaluate Quail VAD** as Silero replacement

### If AI-Coustics Works Well
- Skip Phases 1 & 2 of FFmpeg plan (or keep Phase 1 for archival only)
- Remove Krisp dependency (`@livekit/noise-cancellation-node`)
- Document the switch

### If AI-Coustics Doesn't Solve It
- Proceed with FFmpeg post-processing (Phase 1)
- Implement real-time normalization (Phase 2)
- Consider combining AI-Coustics + normalization

### Investigation Tasks
- [ ] Check if LiveKit has native AI-Coustics plugin (like Krisp)
- [ ] Test AI-Coustics SDK latency in production
- [ ] Compare CPU usage: AI-Coustics vs Krisp
- [ ] Verify 16kHz sample rate compatibility with Deepgram pipeline

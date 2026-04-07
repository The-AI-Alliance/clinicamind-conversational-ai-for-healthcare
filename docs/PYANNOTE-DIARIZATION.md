# Post-Call Speaker Diarization with Pyannote

## Overview

After each call ends, the system submits the recording to [pyannote](https://pyannote.ai) for speaker diarization. This identifies which segments of audio belong to which speaker, enabling accurate speaker labels in the transcript.

This is particularly important for healthcare calls where multiple people (patient, caregiver, family member) may be on the line.

**Key properties:**
- **Fire-and-forget:** Diarization runs asynchronously after call data is already persisted. If it fails, nothing is lost.
- **Dual-mode:** Works with pyannote.ai cloud API or a self-hosted pyannote server.
- **No new dependencies:** Uses Node.js built-in `fetch` for HTTP calls.

## Architecture

```
Call Ends -> Recording stopped (OGG in MinIO)
    |
Shutdown callback (fire-and-forget)
    |
+-- Cloud mode ---------------------------------+
|  Download OGG from MinIO                      |
|  POST /v1/media/input -> presigned PUT URL    |
|  PUT audio to pyannote temp storage           |
|  POST /v1/diarize { url: "media://..." }      |
|  Poll GET /v1/jobs/{jobId}                    |
+-----------------------------------------------+
+-- Self-hosted mode ---------------------------+
|  Generate presigned MinIO URL                 |
|  POST /v1/diarize { url: signedUrl }          |
|  Poll GET /v1/jobs/{jobId}                    |
+-----------------------------------------------+
    |
Align diarization segments with transcript
    |
Update MongoDB call document with speaker IDs/labels
```

## Configuration

### Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PYANNOTE_API_KEY` | No | - | API key for pyannote. If unset, diarization is disabled. |
| `PYANNOTE_MODE` | No | `cloud` | `cloud` for pyannote.ai API, `self-hosted` for local server |
| `PYANNOTE_SELF_HOSTED_URL` | No | - | URL of self-hosted server (e.g., `http://localhost:8000`) |

### Cloud Mode Setup

1. Sign up at [pyannote.ai](https://pyannote.ai) and get an API key
2. Set environment variable:
   ```bash
   export PYANNOTE_API_KEY=pk_...
   export PYANNOTE_MODE=cloud
   ```
3. Deploy the agent. Diarization will run automatically after each call.

### Self-Hosted Mode Setup

1. Build and run the pyannote server (see `services/pyannote-server/README.md`):
   ```bash
   cd services/pyannote-server
   docker build -t pyannote-server .
   docker run -p 8000:8000 \
     -e HF_TOKEN=hf_... \
     -e PYANNOTE_API_KEY=your-key \
     pyannote-server
   ```
2. Set environment variables:
   ```bash
   export PYANNOTE_API_KEY=your-key
   export PYANNOTE_MODE=self-hosted
   export PYANNOTE_SELF_HOSTED_URL=http://localhost:8000
   ```

## How It Works

### 1. Audio Preparation

- **Cloud mode:** The recording is downloaded from MinIO, then uploaded to pyannote's temporary media storage via `POST /v1/media/input`. This is necessary because pyannote.ai cloud cannot reach our internal MinIO.
- **Self-hosted mode:** A presigned MinIO URL is generated (1 hour expiry) and passed directly to the self-hosted server, which downloads it.

### 2. Job Submission

A diarization job is submitted via `POST /v1/diarize` with parameters:
- `minSpeakers: 1` (at least the caller)
- `maxSpeakers: 4` (caller + up to 3 others)
- `confidence: true` (include confidence scores)

### 3. Polling

The service polls `GET /v1/jobs/{jobId}` every 3 seconds until the job reaches a terminal state (`succeeded`, `failed`, or `canceled`). Timeout is 120 seconds.

### 4. Transcript Alignment

Diarization segments are aligned with the existing transcript entries in MongoDB:

1. For each transcript entry where `speaker === 'caller'`, find the pyannote segment with the greatest time overlap
2. Assign a `speakerId` (0, 1, 2...) based on the pyannote speaker label
3. Assign human-readable labels:
   - If only one non-agent speaker: use patient name (from appointment context) or "Caller"
   - If multiple speakers: "Caller", "Speaker 2", "Speaker 3", etc.
4. Update the MongoDB call document with speaker-attributed transcript data

### 5. MongoDB Update

The call document gets updated with:
- `transcript[].speakerId` - integer speaker ID per turn
- `transcript[].speakerLabel` - human-readable label per turn
- `metadata.diarization` - job metadata (provider, jobId, speakerCount, completedAt)

## Troubleshooting

### Diarization not running
- Check that `PYANNOTE_API_KEY` is set
- Check agent logs for "Pyannote not configured, skipping post-call diarization"

### Cloud mode: upload failures
- Verify the API key is valid at pyannote.ai
- Check network connectivity from EC2 to `api.pyannote.ai`

### Self-hosted mode: connection refused
- Verify the pyannote server is running: `curl http://localhost:8000/v1/health`
- Check `PYANNOTE_SELF_HOSTED_URL` is set correctly

### Job timeout
- Default timeout is 120 seconds; long recordings may need more time on CPU
- For CPU-only: expect 30-60 minutes for 1 hour of audio
- Consider using GPU for faster processing

### Model download failures (self-hosted)
- Ensure `HF_TOKEN` is set and has accepted the pyannote model licenses
- Accept licenses at:
  - https://huggingface.co/pyannote/speaker-diarization-3.1
  - https://huggingface.co/pyannote/segmentation-3.0

## File Reference

| File | Purpose |
|------|---------|
| `src/services/pyannote.client.ts` | Unified API client (cloud + self-hosted) |
| `src/services/post-call-diarization.service.ts` | Orchestration: audio prep, submit, poll, align, update |
| `src/config/config.ts` | PYANNOTE_* env var definitions |
| `workers/livekit-agent.ts` | Fire-and-forget trigger in shutdown callback |
| `services/pyannote-server/` | Self-hosted FastAPI diarization server |

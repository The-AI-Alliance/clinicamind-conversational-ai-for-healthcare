# Pyannote Speaker Diarization Server

Self-hosted FastAPI wrapper around [pyannote.audio](https://github.com/pyannote/pyannote-audio) for speaker diarization. Mirrors the pyannote.ai cloud API so the same client works for both modes.

## Prerequisites

- **Hugging Face token** with access to `pyannote/speaker-diarization-3.1`
  - Accept the model license at https://huggingface.co/pyannote/speaker-diarization-3.1
  - Accept the segmentation model license at https://huggingface.co/pyannote/segmentation-3.0
- **GPU (optional but recommended):** NVIDIA GPU with 8GB+ VRAM for fast processing

## Quick Start

### Docker (CPU)

```bash
docker build -t pyannote-server .
docker run -p 8000:8000 \
  -e HF_TOKEN=hf_... \
  -e PYANNOTE_API_KEY=your-api-key \
  pyannote-server
```

### Docker (GPU)

```bash
docker build -f Dockerfile.gpu -t pyannote-server-gpu .
docker run --gpus all -p 8000:8000 \
  -e HF_TOKEN=hf_... \
  -e PYANNOTE_API_KEY=your-api-key \
  pyannote-server-gpu
```

### Docker Compose

```yaml
pyannote:
  build: ./services/pyannote-server
  container_name: pyannote-server
  restart: unless-stopped
  network_mode: host
  environment:
    - HF_TOKEN=${HF_TOKEN}
    - PYANNOTE_API_KEY=${PYANNOTE_API_KEY}
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `HF_TOKEN` | Yes | - | Hugging Face token for model download |
| `PYANNOTE_API_KEY` | No | - | Bearer token for API auth (skip if empty) |
| `PYANNOTE_MODEL` | No | `pyannote/speaker-diarization-3.1` | Model name |
| `MAX_WORKERS` | No | `2` | Max concurrent diarization jobs |

## API

### POST /v1/diarize

Submit a diarization job.

```json
{
  "url": "https://minio.example.com/recordings/call-123/audio.ogg",
  "minSpeakers": 1,
  "maxSpeakers": 4
}
```

Response:

```json
{
  "jobId": "abc-123",
  "status": "created"
}
```

### GET /v1/jobs/{jobId}

Poll for results.

```json
{
  "jobId": "abc-123",
  "status": "succeeded",
  "output": {
    "diarization": [
      { "speaker": "SPEAKER_00", "start": 0.5, "end": 3.2 },
      { "speaker": "SPEAKER_01", "start": 3.5, "end": 7.1 }
    ]
  }
}
```

### GET /v1/health

```json
{
  "status": "ok",
  "modelLoaded": true,
  "device": "cuda",
  "gpuAvailable": true
}
```

## Performance

| Hardware | 1hr Audio Processing Time |
|----------|---------------------------|
| CPU (8 cores) | 30-60 minutes |
| NVIDIA T4 (16GB) | ~1.5 minutes |
| NVIDIA A10G (24GB) | ~1 minute |

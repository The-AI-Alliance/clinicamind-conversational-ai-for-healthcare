"""
Self-hosted pyannote speaker diarization server.

Mirrors the pyannote.ai cloud API shape so the same Node.js client works
for both cloud and self-hosted modes.

Endpoints:
  POST /v1/diarize   - Submit a diarization job
  GET  /v1/jobs/{id}  - Get job status/results
  GET  /v1/health     - Health check

Requires:
  - HF_TOKEN env var (Hugging Face token for pyannote model access)
  - PYANNOTE_API_KEY env var (Bearer token for auth)
"""

import os
import uuid
import time
import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

import requests
import torch
from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("pyannote-server")

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

HF_TOKEN = os.environ.get("HF_TOKEN", "")
API_KEY = os.environ.get("PYANNOTE_API_KEY", "")
MODEL_NAME = os.environ.get("PYANNOTE_MODEL", "pyannote/speaker-diarization-3.1")
MAX_WORKERS = int(os.environ.get("MAX_WORKERS", "2"))

# ---------------------------------------------------------------------------
# Model loading
# ---------------------------------------------------------------------------

pipeline = None
device = None


def load_model():
    global pipeline, device
    from pyannote.audio import Pipeline

    if not HF_TOKEN:
        raise RuntimeError("HF_TOKEN environment variable is required for model download")

    device_str = "cuda" if torch.cuda.is_available() else "cpu"
    device = torch.device(device_str)
    log.info(f"Loading {MODEL_NAME} on {device_str}...")

    pipeline = Pipeline.from_pretrained(MODEL_NAME, use_auth_token=HF_TOKEN)
    pipeline.to(device)
    log.info(f"Model loaded on {device_str}")


# ---------------------------------------------------------------------------
# Job storage (in-memory)
# ---------------------------------------------------------------------------

jobs: dict[str, dict] = {}
executor = ThreadPoolExecutor(max_workers=MAX_WORKERS)

# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------

app = FastAPI(title="pyannote-server", version="1.0.0")


# ---------------------------------------------------------------------------
# Auth middleware
# ---------------------------------------------------------------------------


def verify_auth(authorization: Optional[str] = Header(None)):
    if not API_KEY:
        return  # No auth configured
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization[7:]
    if token != API_KEY:
        raise HTTPException(status_code=403, detail="Invalid API key")


# ---------------------------------------------------------------------------
# Request/Response models
# ---------------------------------------------------------------------------


class DiarizeRequest(BaseModel):
    url: str
    numSpeakers: Optional[int] = None
    minSpeakers: Optional[int] = None
    maxSpeakers: Optional[int] = None
    confidence: Optional[bool] = None


class DiarizeResponse(BaseModel):
    jobId: str
    status: str


class JobResponse(BaseModel):
    jobId: str
    status: str
    output: Optional[dict] = None
    error: Optional[str] = None


class HealthResponse(BaseModel):
    status: str
    modelLoaded: bool
    device: str
    gpuAvailable: bool


# ---------------------------------------------------------------------------
# Worker function
# ---------------------------------------------------------------------------


def run_diarization(job_id: str, audio_url: str, params: dict):
    """Download audio and run pyannote pipeline in background thread."""
    try:
        jobs[job_id]["status"] = "running"

        # Download audio to temp file
        import tempfile

        log.info(f"[{job_id}] Downloading audio from {audio_url[:80]}...")
        resp = requests.get(audio_url, timeout=120)
        resp.raise_for_status()

        suffix = ".ogg" if "ogg" in audio_url.lower() else ".wav"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(resp.content)
            tmp_path = tmp.name

        # Run diarization
        log.info(f"[{job_id}] Running diarization...")
        start = time.time()

        kwargs = {}
        if params.get("numSpeakers"):
            kwargs["num_speakers"] = params["numSpeakers"]
        if params.get("minSpeakers"):
            kwargs["min_speakers"] = params["minSpeakers"]
        if params.get("maxSpeakers"):
            kwargs["max_speakers"] = params["maxSpeakers"]

        diarization = pipeline(tmp_path, **kwargs)
        elapsed = time.time() - start
        log.info(f"[{job_id}] Diarization completed in {elapsed:.1f}s")

        # Convert to segments
        segments = []
        for turn, _, speaker in diarization.itertracks(yield_label=True):
            segments.append(
                {
                    "speaker": speaker,
                    "start": round(turn.start, 3),
                    "end": round(turn.end, 3),
                }
            )

        jobs[job_id]["status"] = "succeeded"
        jobs[job_id]["output"] = {"diarization": segments}

        # Cleanup temp file
        os.unlink(tmp_path)

    except Exception as e:
        log.error(f"[{job_id}] Diarization failed: {e}")
        jobs[job_id]["status"] = "failed"
        jobs[job_id]["error"] = str(e)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@app.post("/v1/diarize", response_model=DiarizeResponse)
def submit_diarization(
    req: DiarizeRequest, authorization: Optional[str] = Header(None)
):
    verify_auth(authorization)

    if pipeline is None:
        raise HTTPException(status_code=503, detail="Model not loaded yet")

    job_id = str(uuid.uuid4())
    jobs[job_id] = {
        "jobId": job_id,
        "status": "created",
        "output": None,
        "error": None,
    }

    params = {
        "numSpeakers": req.numSpeakers,
        "minSpeakers": req.minSpeakers,
        "maxSpeakers": req.maxSpeakers,
    }

    executor.submit(run_diarization, job_id, req.url, params)
    return DiarizeResponse(jobId=job_id, status="created")


@app.get("/v1/jobs/{job_id}", response_model=JobResponse)
def get_job(job_id: str, authorization: Optional[str] = Header(None)):
    verify_auth(authorization)

    if job_id not in jobs:
        raise HTTPException(status_code=404, detail="Job not found")

    job = jobs[job_id]
    return JobResponse(
        jobId=job["jobId"],
        status=job["status"],
        output=job["output"],
        error=job["error"],
    )


@app.get("/v1/health", response_model=HealthResponse)
def health():
    return HealthResponse(
        status="ok" if pipeline is not None else "loading",
        modelLoaded=pipeline is not None,
        device=str(device) if device else "none",
        gpuAvailable=torch.cuda.is_available(),
    )


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------


@app.on_event("startup")
def on_startup():
    load_model()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)

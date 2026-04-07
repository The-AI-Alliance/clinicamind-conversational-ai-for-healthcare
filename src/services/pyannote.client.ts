import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'pyannote-client' });

// ============================================================================
// Types
// ============================================================================

export interface DiarizationOptions {
  numSpeakers?: number;
  minSpeakers?: number;
  maxSpeakers?: number;
  confidence?: boolean;
}

export interface DiarizationSegment {
  speaker: string; // "SPEAKER_00", "SPEAKER_01"
  start: number; // seconds
  end: number; // seconds
  confidence?: number;
}

export interface DiarizationResult {
  jobId: string;
  status: 'pending' | 'created' | 'running' | 'succeeded' | 'failed' | 'canceled';
  segments: DiarizationSegment[];
  speakerCount: number;
  error?: string;
}

// ============================================================================
// Client
// ============================================================================

const CLOUD_BASE_URL = 'https://api.pyannote.ai';

export class PyannoteClient {
  private baseUrl: string;
  private apiKey: string;
  private mode: 'cloud' | 'self-hosted';

  constructor(config: { apiKey: string; mode: 'cloud' | 'self-hosted'; selfHostedUrl?: string }) {
    this.apiKey = config.apiKey;
    this.mode = config.mode;
    this.baseUrl =
      config.mode === 'self-hosted' && config.selfHostedUrl
        ? config.selfHostedUrl.replace(/\/$/, '')
        : CLOUD_BASE_URL;

    logger.info({ mode: this.mode, baseUrl: this.baseUrl }, 'PyannoteClient initialized');
  }

  /**
   * Upload audio to pyannote's temporary media storage (cloud mode only).
   * Returns a media:// URI to use in diarization requests.
   */
  async uploadMedia(audioBuffer: Buffer, callId: string): Promise<string> {
    if (this.mode !== 'cloud') {
      throw new Error('uploadMedia is only available in cloud mode');
    }

    // Step 1: Request a presigned upload URL using media:// URI scheme
    const mediaUri = `media://${callId}.ogg`;
    const inputRes = await fetch(`${this.baseUrl}/v1/media/input`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url: mediaUri }),
    });

    if (!inputRes.ok) {
      const body = await inputRes.text();
      throw new Error(`Failed to get media upload URL: ${inputRes.status} ${body}`);
    }

    const inputData = (await inputRes.json()) as { url: string };
    logger.debug({ callId, mediaUri }, 'Got presigned upload URL');

    // Step 2: PUT the audio file to the presigned URL
    const putRes = await fetch(inputData.url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: audioBuffer,
    });

    if (!putRes.ok) {
      const body = await putRes.text();
      throw new Error(`Failed to upload media: ${putRes.status} ${body}`);
    }

    logger.info({ callId, mediaUri }, 'Audio uploaded to pyannote media storage');
    return mediaUri;
  }

  /**
   * Submit a diarization job. Returns the job ID.
   *
   * @param audioUrl - media:// URI (cloud) or presigned URL (self-hosted)
   * @param options - diarization parameters
   */
  async submitDiarization(audioUrl: string, options?: DiarizationOptions): Promise<string> {
    const body: Record<string, unknown> = { url: audioUrl };

    if (options?.numSpeakers !== undefined) body.numSpeakers = options.numSpeakers;
    if (options?.minSpeakers !== undefined) body.minSpeakers = options.minSpeakers;
    if (options?.maxSpeakers !== undefined) body.maxSpeakers = options.maxSpeakers;
    if (options?.confidence !== undefined) body.confidence = options.confidence;

    const res = await fetch(`${this.baseUrl}/v1/diarize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const resBody = await res.text();
      throw new Error(`Failed to submit diarization: ${res.status} ${resBody}`);
    }

    const data = (await res.json()) as { jobId: string; status: string };
    logger.info({ jobId: data.jobId, status: data.status }, 'Diarization job submitted');
    return data.jobId;
  }

  /**
   * Get the result of a diarization job.
   */
  async getJobResult(jobId: string): Promise<DiarizationResult> {
    const res = await fetch(`${this.baseUrl}/v1/jobs/${jobId}`, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Failed to get job result: ${res.status} ${body}`);
    }

    const data = (await res.json()) as {
      jobId: string;
      status: string;
      output?: {
        diarization?: Array<{ speaker: string; start: number; end: number; confidence?: number }>;
      };
      error?: string;
    };

    const segments: DiarizationSegment[] = data.output?.diarization || [];
    const uniqueSpeakers = new Set(segments.map((s) => s.speaker));

    return {
      jobId: data.jobId,
      status: data.status as DiarizationResult['status'],
      segments,
      speakerCount: uniqueSpeakers.size,
      error: data.error,
    };
  }

  /**
   * Poll for job completion with timeout.
   */
  async waitForResult(
    jobId: string,
    timeoutMs = 120_000,
    pollIntervalMs = 3_000
  ): Promise<DiarizationResult> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const result = await this.getJobResult(jobId);

      if (result.status === 'succeeded' || result.status === 'failed' || result.status === 'canceled') {
        logger.info(
          { jobId, status: result.status, segments: result.segments.length, speakerCount: result.speakerCount },
          'Diarization job completed'
        );
        return result;
      }

      logger.debug({ jobId, status: result.status }, 'Diarization job still running, polling...');
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    throw new Error(`Diarization job ${jobId} timed out after ${timeoutMs}ms`);
  }
}

// ============================================================================
// Singleton
// ============================================================================

let clientInstance: PyannoteClient | null = null;

export function getPyannoteClient(): PyannoteClient | null {
  if (clientInstance) return clientInstance;

  const config = getConfig();
  if (!config.pyannote) return null;

  clientInstance = new PyannoteClient(config.pyannote);
  return clientInstance;
}

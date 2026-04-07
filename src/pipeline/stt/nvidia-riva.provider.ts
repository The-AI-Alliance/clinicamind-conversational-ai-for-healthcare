import {
  ISpeechToText,
  STTConfig,
  STTStream,
  STTStreamEvents,
  TranscriptResult,
  DEFAULT_STT_CONFIG,
} from './stt.interface.js';
import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'nvidia-riva-stt' });

interface RivaStreamingResponse {
  results?: Array<{
    alternatives?: Array<{
      transcript?: string;
      words?: Array<{
        word: string;
        startTime?: string;
        endTime?: string;
        confidence?: number;
      }>;
      confidence?: number;
    }>;
    isFinal?: boolean;
    languageCode?: string;
  }>;
}

export class NvidiaRivaProvider implements ISpeechToText {
  readonly name = 'nvidia-riva';
  private _isAvailable = false;
  private baseUrl: string | null = null;
  private apiKey: string | null = null;

  get isAvailable(): boolean {
    const config = getConfig();
    return this._isAvailable && !!config.nvidiaRiva?.url;
  }

  private getConnectionInfo(): { baseUrl: string; apiKey?: string } {
    if (!this.baseUrl) {
      const config = getConfig();
      if (!config.nvidiaRiva?.url) {
        throw new Error('NVIDIA Riva URL not configured');
      }
      this.baseUrl = config.nvidiaRiva.url;
      this.apiKey = config.nvidiaRiva.apiKey ?? null;
    }
    return { baseUrl: this.baseUrl, apiKey: this.apiKey ?? undefined };
  }

  async startStream(config: STTConfig, events: STTStreamEvents): Promise<STTStream> {
    const mergedConfig = { ...DEFAULT_STT_CONFIG, ...config };
    const { baseUrl, apiKey } = this.getConnectionInfo();

    logger.debug({ config: mergedConfig, baseUrl }, 'Starting NVIDIA Riva stream');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const wsUrl = baseUrl.replace('https://', 'wss://').replace('http://', 'ws://');
    const ws = new WebSocket(`${wsUrl}/v1/asr/stream`, {
      headers,
    } as WebSocketInit);

    let lastFinalResult: TranscriptResult | null = null;
    let isOpen = false;

    return new Promise((resolve, reject) => {
      const stream: STTStream = {
        pushAudio: (chunk: Buffer) => {
          if (isOpen && ws.readyState === WebSocket.OPEN) {
            ws.send(chunk);
          }
        },
        end: async () => {
          if (isOpen && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'end' }));
          }
          return lastFinalResult;
        },
        close: () => {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        },
      };

      ws.onopen = () => {
        isOpen = true;
        logger.debug('NVIDIA Riva connection opened');

        ws.send(
          JSON.stringify({
            config: {
              languageCode: mergedConfig.language,
              model: mergedConfig.model || 'parakeet-ctc-1.1b',
              encoding: mergedConfig.encoding.toUpperCase(),
              sampleRateHertz: mergedConfig.sampleRate,
              audioChannelCount: mergedConfig.channels,
              enableWordTimeOffsets: mergedConfig.enableWordTimestamps,
              enableAutomaticPunctuation: mergedConfig.enablePunctuation,
              interimResults: mergedConfig.interimResults,
            },
          })
        );

        resolve(stream);
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data as string) as RivaStreamingResponse;

          for (const result of data.results ?? []) {
            const alternative = result.alternatives?.[0];
            if (!alternative) continue;

            const transcript: TranscriptResult = {
              text: alternative.transcript ?? '',
              words:
                alternative.words?.map((w) => ({
                  word: w.word,
                  start: parseFloat(w.startTime ?? '0'),
                  end: parseFloat(w.endTime ?? '0'),
                  confidence: w.confidence ?? 0,
                })) ?? [],
              isFinal: result.isFinal ?? false,
              confidence: alternative.confidence ?? 0,
              language: result.languageCode,
            };

            if (transcript.isFinal && transcript.text) {
              lastFinalResult = transcript;
            }

            if (transcript.text) {
              events.onTranscript(transcript);
            }
          }
        } catch (error) {
          logger.error({ error, data: event.data }, 'Failed to parse NVIDIA Riva response');
        }
      };

      ws.onerror = (error) => {
        logger.error({ error }, 'NVIDIA Riva WebSocket error');
        this._isAvailable = false;
        events.onError(new Error('NVIDIA Riva WebSocket error'));
        reject(error);
      };

      ws.onclose = () => {
        isOpen = false;
        logger.debug('NVIDIA Riva connection closed');
        events.onClose();
      };

      setTimeout(() => {
        if (!isOpen) {
          reject(new Error('NVIDIA Riva connection timeout'));
        }
      }, 10000);
    });
  }

  async isHealthy(): Promise<boolean> {
    try {
      const { baseUrl, apiKey } = this.getConnectionInfo();

      const headers: Record<string, string> = {};
      if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
      }

      const response = await fetch(`${baseUrl}/v1/health`, { headers });
      const healthy = response.ok;
      this._isAvailable = healthy;
      return healthy;
    } catch (error) {
      logger.error({ error }, 'NVIDIA Riva health check failed');
      this._isAvailable = false;
      return false;
    }
  }
}

interface WebSocketInit {
  headers?: Record<string, string>;
}

let instance: NvidiaRivaProvider | null = null;

export function getNvidiaRivaProvider(): NvidiaRivaProvider {
  if (!instance) {
    instance = new NvidiaRivaProvider();
  }
  return instance;
}

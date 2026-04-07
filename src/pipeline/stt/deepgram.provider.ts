import { createClient, LiveTranscriptionEvents } from '@deepgram/sdk';
import type { DeepgramClient, ListenLiveClient } from '@deepgram/sdk';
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

const logger = createChildLogger({ module: 'deepgram-stt' });

export class DeepgramProvider implements ISpeechToText {
  readonly name = 'deepgram';
  private client: DeepgramClient | null = null;
  private _isAvailable = true;

  get isAvailable(): boolean {
    return this._isAvailable;
  }

  private getClient(): DeepgramClient {
    if (!this.client) {
      const config = getConfig();
      this.client = createClient(config.deepgram.apiKey);
    }
    return this.client;
  }

  async startStream(config: STTConfig, events: STTStreamEvents): Promise<STTStream> {
    const mergedConfig = { ...DEFAULT_STT_CONFIG, ...config };
    const client = this.getClient();

    logger.debug({ config: mergedConfig }, 'Starting Deepgram stream');

    const connection = client.listen.live({
      model: mergedConfig.medicalVocabulary ? 'nova-3-medical' : 'nova-3',
      language: mergedConfig.language,
      smart_format: mergedConfig.enablePunctuation,
      punctuate: mergedConfig.enablePunctuation,
      interim_results: mergedConfig.interimResults,
      endpointing: 500,  // Fast endpointing at 500ms for speech_final
      utterance_end_ms: 1000,  // Backup for edge cases
      vad_events: true,
      encoding: mergedConfig.encoding,
      sample_rate: mergedConfig.sampleRate,
      channels: mergedConfig.channels,
    });

    let lastFinalResult: TranscriptResult | null = null;
    let isOpen = false;

    return new Promise((resolve, reject) => {
      const stream: STTStream = {
        pushAudio: (chunk: Buffer) => {
          if (isOpen) {
            // Send as ArrayBuffer which is accepted by the WebSocket
            connection.send(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength));
          }
        },
        end: async () => {
          if (isOpen) {
            connection.requestClose();
          }
          return lastFinalResult;
        },
        close: () => {
          if (isOpen) {
            connection.requestClose();
          }
        },
      };

      connection.on(LiveTranscriptionEvents.Open, () => {
        isOpen = true;
        logger.debug('Deepgram connection opened');
        resolve(stream);
      });

      connection.on(LiveTranscriptionEvents.Transcript, (data) => {
        const alternative = data.channel?.alternatives?.[0];
        if (!alternative) return;

        // Check for speech_final (fast endpointing signal)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const speechFinal = (data as any).speech_final ?? false;

        const result: TranscriptResult = {
          text: alternative.transcript || '',
          words:
            alternative.words?.map((w: { word: string; start: number; end: number; confidence: number }) => ({
              word: w.word,
              start: w.start,
              end: w.end,
              confidence: w.confidence,
            })) ?? [],
          isFinal: data.is_final ?? false,
          confidence: alternative.confidence ?? 0,
          language: data.channel?.detected_language,
          duration: data.duration,
        };

        if (result.isFinal && result.text) {
          lastFinalResult = result;
        }

        if (result.text) {
          events.onTranscript(result);
        }

        // Fire speech_final event for fast turn detection
        if (speechFinal && result.text && events.onSpeechFinal) {
          logger.debug({ text: result.text }, 'Speech final detected (endpointing)');
          events.onSpeechFinal(result);
        }
      });

      // Listen for UtteranceEnd event (backup for edge cases)
      connection.on(LiveTranscriptionEvents.UtteranceEnd, () => {
        logger.debug('Utterance end detected');
        if (events.onUtteranceEnd) {
          events.onUtteranceEnd();
        }
      });

      connection.on(LiveTranscriptionEvents.Error, (error) => {
        logger.error({ error }, 'Deepgram error');
        this._isAvailable = false;
        events.onError(error instanceof Error ? error : new Error(String(error)));
      });

      connection.on(LiveTranscriptionEvents.Close, () => {
        isOpen = false;
        logger.debug('Deepgram connection closed');
        events.onClose();
      });

      setTimeout(() => {
        if (!isOpen) {
          reject(new Error('Deepgram connection timeout'));
        }
      }, 10000);
    });
  }

  async isHealthy(): Promise<boolean> {
    try {
      const client = this.getClient();
      await client.manage.getProjects();
      this._isAvailable = true;
      return true;
    } catch (error) {
      logger.error({ error }, 'Deepgram health check failed');
      this._isAvailable = false;
      return false;
    }
  }
}

let instance: DeepgramProvider | null = null;

export function getDeepgramProvider(): DeepgramProvider {
  if (!instance) {
    instance = new DeepgramProvider();
  }
  return instance;
}

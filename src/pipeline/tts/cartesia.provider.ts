import { CartesiaClient } from '@cartesia/cartesia-js';
import {
  ITextToSpeech,
  TTSConfig,
  TTSStreamEvents,
  TTSStream,
  AudioChunk,
  DEFAULT_TTS_CONFIG,
} from './tts.interface.js';
import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'cartesia-tts' });

export class CartesiaProvider implements ITextToSpeech {
  readonly name = 'cartesia';
  private client: CartesiaClient | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private wsClient: any = null;
  private _isAvailable = true;

  get isAvailable(): boolean {
    return this._isAvailable;
  }

  private getClient(): CartesiaClient {
    if (!this.client) {
      const config = getConfig();
      this.client = new CartesiaClient({
        apiKey: config.cartesia.apiKey,
      });
    }
    return this.client;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async getWebSocketClient(sampleRate: number): Promise<any> {
    const client = this.getClient();

    if (!this.wsClient) {
      this.wsClient = client.tts.websocket({
        sampleRate,
        container: 'raw',
        encoding: 'pcm_s16le',
      });
      await this.wsClient.connect();
      logger.info('Cartesia WebSocket connected');
    }

    return this.wsClient;
  }

  /**
   * Synthesize with WebSocket streaming - calls onChunk for each audio chunk as it arrives
   */
  async synthesizeStreaming(
    text: string,
    config: TTSConfig,
    onChunk: (chunk: Buffer, isFirst: boolean) => void,
    onComplete: () => void
  ): Promise<void> {
    const mergedConfig = { ...DEFAULT_TTS_CONFIG, ...config };
    const appConfig = getConfig();
    const startTime = Date.now();

    logger.debug({ text: text.substring(0, 50), config: mergedConfig }, 'Synthesizing speech (WebSocket streaming)');

    try {
      const ws = await this.getWebSocketClient(mergedConfig.sampleRate);

      const response = await ws.send({
        modelId: 'sonic-english',
        transcript: text,
        voice: {
          mode: 'id',
          id: mergedConfig.voiceId || appConfig.cartesia.voiceId,
        },
        language: 'en',
        // Dynamic speed control for pace matching (0.75x - 1.3x)
        ...(mergedConfig.speed && mergedConfig.speed !== 1.0 ? {
          output_format: {
            speed: mergedConfig.speed,
          },
        } : {}),
      }, { timeout: 10000 });

      let isFirst = true;
      let firstChunkTime: number | null = null;
      let totalBytes = 0;
      let lastSentIndex = 0;

      // Listen for audio chunks from the source
      response.source.on('enqueue', async () => {
        // Only read newly added data (from lastSentIndex to writeIndex)
        const currentWriteIndex = response.source.writeIndex;
        if (currentWriteIndex > lastSentIndex) {
          const buffer = response.source.buffer;
          // Get only the new bytes (buffer is a TypedArray)
          const newData = buffer.slice(lastSentIndex, currentWriteIndex);
          const chunk = Buffer.from(newData.buffer, newData.byteOffset, newData.byteLength);

          if (isFirst && chunk.length > 0) {
            firstChunkTime = Date.now();
            logger.info({
              ttfb: firstChunkTime - startTime,
              chunkSize: chunk.length
            }, 'Cartesia first chunk received');
          }

          totalBytes += chunk.length;
          onChunk(chunk, isFirst);
          isFirst = false;
          lastSentIndex = currentWriteIndex;
        }
      });

      // Wait for stream to complete
      await new Promise<void>((resolve) => {
        response.source.once('close').then(() => {
          // Send any remaining data
          const currentWriteIndex = response.source.writeIndex;
          if (currentWriteIndex > lastSentIndex) {
            const buffer = response.source.buffer;
            const newData = buffer.slice(lastSentIndex, currentWriteIndex);
            const chunk = Buffer.from(newData.buffer, newData.byteOffset, newData.byteLength);
            if (chunk.length > 0) {
              totalBytes += chunk.length;
              onChunk(chunk, false);
            }
          }

          const totalTime = Date.now() - startTime;
          logger.info({
            totalTime,
            ttfb: firstChunkTime ? firstChunkTime - startTime : null,
            totalBytes,
            text: text.substring(0, 30)
          }, 'Cartesia streaming complete');
          onComplete();
          resolve();
        });
      });

    } catch (error) {
      logger.error({ error }, 'Cartesia WebSocket synthesis error');
      this._isAvailable = false;
      throw error;
    }
  }

  async synthesizeStream(
    text: string,
    config: TTSConfig,
    events: TTSStreamEvents
  ): Promise<void> {
    const mergedConfig = { ...DEFAULT_TTS_CONFIG, ...config };
    const appConfig = getConfig();
    const client = this.getClient();

    logger.debug({ text: text.substring(0, 50), config: mergedConfig }, 'Synthesizing speech');

    try {
      const responseStream = await client.tts.bytes({
        modelId: 'sonic-english',
        transcript: text,
        voice: {
          mode: 'id',
          id: mergedConfig.voiceId || appConfig.cartesia.voiceId,
        },
        outputFormat: {
          container: 'raw',
          encoding: 'pcm_s16le',
          sampleRate: mergedConfig.sampleRate,
        },
        // Dynamic speed control for pace matching (0.75x - 1.3x)
        ...(mergedConfig.speed && mergedConfig.speed !== 1.0 ? {
          _experimental_voice_controls: {
            speed: mergedConfig.speed < 1.0 ? 'slow' : mergedConfig.speed > 1.1 ? 'fast' : 'normal',
          },
        } : {}),
      });

      // Collect all chunks from the stream
      const chunks: Buffer[] = [];
      for await (const chunk of responseStream) {
        chunks.push(Buffer.from(chunk));
      }
      const audioData = Buffer.concat(chunks);

      const audioChunk: AudioChunk = {
        data: audioData,
        sampleRate: mergedConfig.sampleRate,
        channels: 1,
        durationMs: (audioData.length / 2 / mergedConfig.sampleRate) * 1000,
        isFinal: true,
      };
      events.onAudio(audioChunk);
      events.onComplete();
    } catch (error) {
      logger.error({ error }, 'Cartesia synthesis error');
      this._isAvailable = false;
      events.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  async synthesize(text: string, config: TTSConfig): Promise<Buffer> {
    const chunks: Buffer[] = [];

    return new Promise((resolve, reject) => {
      this.synthesizeStream(text, config, {
        onAudio: (chunk) => {
          chunks.push(chunk.data);
        },
        onError: (error) => {
          reject(error);
        },
        onComplete: () => {
          resolve(Buffer.concat(chunks));
        },
      }).catch(reject);
    });
  }

  async startInteractiveStream(
    config: TTSConfig,
    events: TTSStreamEvents
  ): Promise<TTSStream> {
    const mergedConfig = { ...DEFAULT_TTS_CONFIG, ...config };

    logger.debug({ config: mergedConfig }, 'Starting interactive TTS stream');

    let textBuffer = '';

    const stream: TTSStream = {
      pushText: (text: string) => {
        textBuffer += text;
      },

      flush: async () => {
        if (textBuffer.trim()) {
          await this.synthesizeStream(textBuffer, mergedConfig, events);
          textBuffer = '';
        }
      },

      close: () => {
        textBuffer = '';
        if (this.wsClient) {
          this.wsClient.disconnect();
          this.wsClient = null;
        }
      },
    };

    return stream;
  }

  async isHealthy(): Promise<boolean> {
    try {
      const client = this.getClient();
      const voices = await client.voices.list();
      this._isAvailable = Array.isArray(voices) && voices.length > 0;
      return this._isAvailable;
    } catch (error) {
      logger.error({ error }, 'Cartesia health check failed');
      this._isAvailable = false;
      return false;
    }
  }

  disconnect(): void {
    if (this.wsClient) {
      this.wsClient.disconnect();
      this.wsClient = null;
    }
  }
}

let instance: CartesiaProvider | null = null;

export function getCartesiaProvider(): CartesiaProvider {
  if (!instance) {
    instance = new CartesiaProvider();
  }
  return instance;
}

export function getTTSProvider(): ITextToSpeech {
  return getCartesiaProvider();
}

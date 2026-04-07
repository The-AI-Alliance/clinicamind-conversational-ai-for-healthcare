/**
 * Streaming Rime TTS Implementation
 *
 * The official @livekit/agents-plugin-rime uses non-streaming HTTP which
 * waits for the entire audio buffer before playback, causing 1-3s latency.
 *
 * This implementation properly streams audio chunks as they arrive,
 * achieving Rime's advertised sub-200ms TTFB.
 *
 * Based on: https://docs.rime.ai/api-reference/latency#streaming
 */

import { type APIConnectOptions, AudioByteStream, Future, log, shortuuid, tts } from '@livekit/agents';
import { request } from 'node:https';
import { request as httpRequest, type IncomingMessage } from 'node:http';

const RIME_BASE_URL = 'https://users.rime.ai/v1/rime-tts';
const NUM_CHANNELS = 1;

export interface StreamingRimeTTSOptions {
  apiKey: string;
  speaker: string;
  modelId: 'arcana' | 'mistv2' | string;
  lang?: string;
  samplingRate?: number;
  speedAlpha?: number;
  noTextNormalization?: boolean;
  baseURL?: string;
}

const defaultOptions: Partial<StreamingRimeTTSOptions> = {
  modelId: 'mistv2',
  speaker: 'cove',
  lang: 'eng',
  samplingRate: 16000,
  noTextNormalization: true,
  baseURL: RIME_BASE_URL,
};

/**
 * Get the appropriate sample rate for the model
 */
function getSampleRate(opts: StreamingRimeTTSOptions): number {
  if (opts.samplingRate) {
    return opts.samplingRate;
  }
  switch (opts.modelId) {
    case 'arcana':
      return 24000;
    case 'mistv2':
      return 16000;
    default:
      return 24000;
  }
}

/**
 * Streaming Rime TTS - processes audio chunks as they arrive
 *
 * Extends the LiveKit TTS base class to be compatible with AgentSession
 */
export class StreamingRimeTTS extends tts.TTS {
  private opts: StreamingRimeTTSOptions;
  label = 'rime-streaming.TTS';
  private _logger = log();

  constructor(opts: Partial<StreamingRimeTTSOptions> = {}) {
    const mergedOpts = { ...defaultOptions, ...opts } as StreamingRimeTTSOptions;
    const sampleRate = getSampleRate(mergedOpts);

    super(sampleRate, NUM_CHANNELS, {
      streaming: true,
    });

    this.opts = mergedOpts;

    if (!this.opts.apiKey) {
      throw new Error('Rime API key is required');
    }

    this._logger.info(
      {
        model: this.opts.modelId,
        speaker: this.opts.speaker,
        sampleRate,
        streaming: true,
      },
      'Streaming Rime TTS initialized'
    );
  }

  updateOptions(opts: Partial<StreamingRimeTTSOptions>): void {
    this.opts = { ...this.opts, ...opts };
  }

  /**
   * Synthesize text to speech with streaming response
   */
  synthesize(
    text: string,
    connOptions?: APIConnectOptions,
    abortSignal?: AbortSignal
  ): tts.ChunkedStream {
    const sampleRate = getSampleRate(this.opts);
    return new StreamingRimeChunkedStream(this, text, this.opts, sampleRate, connOptions, abortSignal);
  }

  stream(): tts.SynthesizeStream {
    throw new Error('SynthesizeStream not implemented - use synthesize()');
  }
}

/**
 * Custom ChunkedStream that properly streams Rime audio
 * Follows the same pattern as Cartesia's ChunkedStream implementation
 */
class StreamingRimeChunkedStream extends tts.ChunkedStream {
  label = 'rime-streaming.ChunkedStream';
  #opts: StreamingRimeTTSOptions;
  #sampleRate: number;
  #logger = log();
  #text: string;

  constructor(
    tts: tts.TTS,
    text: string,
    opts: StreamingRimeTTSOptions,
    sampleRate: number,
    connOptions?: APIConnectOptions,
    abortSignal?: AbortSignal
  ) {
    super(text, tts, connOptions, abortSignal);
    this.#text = text;
    this.#opts = opts;
    this.#sampleRate = sampleRate;
  }

  protected async run(): Promise<void> {
    // Debug: Verify run() is being called
    console.error('[RIME STREAMING] run() method started');

    try {
      await this.runImpl();
    } catch (error) {
      console.error('[RIME STREAMING] run() error:', error);
      throw error;
    }
  }

  private async runImpl(): Promise<void> {
    const requestId = shortuuid();
    const bstream = new AudioByteStream(this.#sampleRate, NUM_CHANNELS);
    const doneFut = new Future<void>();

    const url = new URL(this.#opts.baseURL || RIME_BASE_URL);
    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps ? request : httpRequest;

    // Build request body
    const body = JSON.stringify({
      text: this.#text,
      speaker: this.#opts.speaker,
      modelId: this.#opts.modelId,
      lang: this.#opts.lang,
      samplingRate: this.#opts.samplingRate,
      speedAlpha: this.#opts.speedAlpha,
      noTextNormalization: this.#opts.noTextNormalization,
    });

    this.#logger.debug(
      {
        url: url.toString(),
        text: this.#text.substring(0, 50),
        speaker: this.#opts.speaker,
        modelId: this.#opts.modelId,
      },
      'Rime TTS request starting'
    );

    const startTime = Date.now();
    let firstChunkTime: number | null = null;

    const req = requestFn(
      {
        hostname: url.hostname,
        port: parseInt(url.port) || (isHttps ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        signal: this.abortSignal,
        headers: {
          Accept: 'audio/pcm',
          Authorization: `Bearer ${this.#opts.apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res: IncomingMessage) => {
        this.#logger.debug(
          {
            status: res.statusCode,
            statusMessage: res.statusMessage,
          },
          'Rime TTS response received'
        );

        if (res.statusCode !== 200) {
          // Collect error body
          let errorBody = '';
          res.on('data', (chunk) => {
            errorBody += chunk.toString();
          });
          res.on('close', () => {
            this.#logger.error(
              {
                status: res.statusCode,
                statusMessage: res.statusMessage,
                body: errorBody,
              },
              'Rime TTS request failed'
            );
            this.queue.close();
            doneFut.resolve();
          });
          return;
        }

        // Stream chunks as they arrive
        res.on('data', (chunk: Buffer) => {
          if (firstChunkTime === null) {
            firstChunkTime = Date.now();
            this.#logger.debug(
              {
                ttfbMs: firstChunkTime - startTime,
                chunkSize: chunk.length,
              },
              'Rime streaming TTFB'
            );
          }

          // Process audio frames immediately - convert Buffer to ArrayBuffer
          const arrayBuffer = new Uint8Array(chunk).buffer;
          for (const frame of bstream.write(arrayBuffer)) {
            this.queue.put({
              requestId,
              frame,
              final: false,
              segmentId: requestId,
            });
          }
        });

        res.on('close', () => {
          // Flush remaining audio
          for (const frame of bstream.flush()) {
            this.queue.put({
              requestId,
              frame,
              final: false,
              segmentId: requestId,
            });
          }
          this.queue.close();

          const totalTime = Date.now() - startTime;
          this.#logger.debug(
            {
              ttfbMs: firstChunkTime ? firstChunkTime - startTime : null,
              totalMs: totalTime,
              textLength: this.#text.length,
            },
            'Rime streaming complete'
          );

          doneFut.resolve();
        });

        res.on('error', (err) => {
          if (err.message === 'aborted') return;
          this.#logger.error({ err }, 'Rime TTS response error');
        });
      }
    );

    req.on('error', (err: Error & { name?: string }) => {
      if (err.name === 'AbortError') return;
      this.#logger.error({ err }, 'Rime TTS request error');
    });
    req.on('close', () => doneFut.resolve());
    req.write(body);
    req.end();

    await doneFut.await;
  }
}

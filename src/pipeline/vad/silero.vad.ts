import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'silero-vad' });

export interface VADConfig {
  sampleRate?: number;
  frameSize?: number;
  threshold?: number;
  minSpeechDurationMs?: number;
  minSilenceDurationMs?: number;
  preSpeechPadMs?: number;
  postSpeechPadMs?: number;
}

export interface VADEvent {
  type: 'speech_start' | 'speech_end' | 'speech_segment';
  timestamp: number;
  audioData?: Buffer;
  probability?: number;
}

export interface VADStreamEvents {
  onSpeechStart: (timestamp: number) => void;
  onSpeechEnd: (timestamp: number, audioData: Buffer) => void;
  onVADResult: (probability: number, isSpeech: boolean) => void;
}

export interface VADStream {
  pushAudio(chunk: Buffer): void;
  reset(): void;
  close(): void;
}

const DEFAULT_VAD_CONFIG: Required<VADConfig> = {
  sampleRate: 16000,
  frameSize: 512,
  threshold: 0.5,
  minSpeechDurationMs: 250,
  minSilenceDurationMs: 300,
  preSpeechPadMs: 100,
  postSpeechPadMs: 100,
};

type VADState = 'idle' | 'speech' | 'silence_after_speech';

export class SileroVAD {
  private config: Required<VADConfig>;
  private state: VADState = 'idle';
  private speechBuffer: Buffer[] = [];
  private preSpeechBuffer: Buffer[] = [];
  private speechStartTime = 0;
  private silenceStartTime = 0;
  private currentTime = 0;
  private frameCount = 0;

  constructor(config?: VADConfig) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config };
  }

  createStream(events: VADStreamEvents): VADStream {
    this.reset();

    return {
      pushAudio: (chunk: Buffer) => {
        this.processAudio(chunk, events);
      },
      reset: () => {
        this.reset();
      },
      close: () => {
        this.finalize(events);
      },
    };
  }

  private reset(): void {
    this.state = 'idle';
    this.speechBuffer = [];
    this.preSpeechBuffer = [];
    this.speechStartTime = 0;
    this.silenceStartTime = 0;
    this.currentTime = 0;
    this.frameCount = 0;
  }

  private processAudio(chunk: Buffer, events: VADStreamEvents): void {
    const frameDurationMs = (this.config.frameSize / this.config.sampleRate) * 1000;
    this.currentTime = this.frameCount * frameDurationMs;
    this.frameCount++;

    const probability = this.calculateSpeechProbability(chunk);
    const isSpeech = probability >= this.config.threshold;

    events.onVADResult(probability, isSpeech);

    const maxPreSpeechFrames = Math.ceil(this.config.preSpeechPadMs / frameDurationMs);
    this.preSpeechBuffer.push(chunk);
    if (this.preSpeechBuffer.length > maxPreSpeechFrames) {
      this.preSpeechBuffer.shift();
    }

    switch (this.state) {
      case 'idle':
        if (isSpeech) {
          this.state = 'speech';
          this.speechStartTime = this.currentTime;
          this.speechBuffer = [...this.preSpeechBuffer];
          logger.debug({ timestamp: this.currentTime }, 'Speech started');
          events.onSpeechStart(this.currentTime);
        }
        break;

      case 'speech':
        this.speechBuffer.push(chunk);
        if (!isSpeech) {
          this.state = 'silence_after_speech';
          this.silenceStartTime = this.currentTime;
        }
        break;

      case 'silence_after_speech':
        this.speechBuffer.push(chunk);
        if (isSpeech) {
          this.state = 'speech';
        } else {
          const silenceDuration = this.currentTime - this.silenceStartTime;
          if (silenceDuration >= this.config.minSilenceDurationMs) {
            const speechDuration = this.currentTime - this.speechStartTime;
            if (speechDuration >= this.config.minSpeechDurationMs) {
              const audioData = Buffer.concat(this.speechBuffer);
              logger.debug(
                { timestamp: this.currentTime, duration: speechDuration },
                'Speech ended'
              );
              events.onSpeechEnd(this.currentTime, audioData);
            }
            this.state = 'idle';
            this.speechBuffer = [];
          }
        }
        break;
    }
  }

  private finalize(events: VADStreamEvents): void {
    if (this.state === 'speech' || this.state === 'silence_after_speech') {
      if (this.speechBuffer.length > 0) {
        const speechDuration = this.currentTime - this.speechStartTime;
        if (speechDuration >= this.config.minSpeechDurationMs) {
          const audioData = Buffer.concat(this.speechBuffer);
          events.onSpeechEnd(this.currentTime, audioData);
        }
      }
    }
    this.reset();
  }

  private calculateSpeechProbability(chunk: Buffer): number {
    const samples = new Int16Array(
      chunk.buffer,
      chunk.byteOffset,
      chunk.length / 2
    );

    let energy = 0;
    let zeroCrossings = 0;

    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!;
      energy += sample * sample;

      if (i > 0) {
        const prev = samples[i - 1]!;
        if ((sample >= 0 && prev < 0) || (sample < 0 && prev >= 0)) {
          zeroCrossings++;
        }
      }
    }

    energy = energy / samples.length;
    const rms = Math.sqrt(energy);

    const normalizedRms = Math.min(rms / 8000, 1);
    const zeroCrossingRate = zeroCrossings / samples.length;
    const zcWeight = zeroCrossingRate > 0.1 && zeroCrossingRate < 0.5 ? 0.3 : 0;

    const probability = Math.min(normalizedRms + zcWeight, 1);

    return probability;
  }
}

let instance: SileroVAD | null = null;

export function getVAD(config?: VADConfig): SileroVAD {
  if (!instance || config) {
    instance = new SileroVAD(config);
  }
  return instance;
}

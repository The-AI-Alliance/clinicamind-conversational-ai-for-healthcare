export interface AudioChunk {
  data: Buffer;
  sampleRate: number;
  channels: number;
  durationMs: number;
  isFinal: boolean;
}

export interface TTSConfig {
  voiceId?: string;
  language?: string;
  speed?: number;
  pitch?: number;
  sampleRate?: number;
  encoding?: 'pcm_s16le' | 'pcm_f32le' | 'opus' | 'mp3';
  stability?: number;
  similarityBoost?: number;
  emotion?: string;
}

export interface TTSStreamEvents {
  onAudio: (chunk: AudioChunk) => void;
  onError: (error: Error) => void;
  onComplete: () => void;
}

export interface TTSStream {
  pushText(text: string): void;
  flush(): Promise<void>;
  close(): void;
}

export interface ITextToSpeech {
  readonly name: string;
  readonly isAvailable: boolean;

  synthesizeStream(
    text: string,
    config: TTSConfig,
    events: TTSStreamEvents
  ): Promise<void>;

  synthesize(text: string, config: TTSConfig): Promise<Buffer>;

  startInteractiveStream(config: TTSConfig, events: TTSStreamEvents): Promise<TTSStream>;

  isHealthy(): Promise<boolean>;
}

export const DEFAULT_TTS_CONFIG: Required<TTSConfig> = {
  voiceId: '248be419-c632-4f23-adf1-5324ed7dbf1d', // Warm, friendly female voice
  language: 'en-US',
  speed: 1.0,
  pitch: 1.0,
  sampleRate: 24000,
  encoding: 'pcm_s16le',
  stability: 0.5,
  similarityBoost: 0.75,
  emotion: 'neutral',
};

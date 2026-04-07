export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  confidence: number;
}

export interface TranscriptResult {
  text: string;
  words: TranscriptWord[];
  isFinal: boolean;
  confidence: number;
  language?: string;
  duration?: number;
}

export interface STTConfig {
  language?: string;
  model?: string;
  sampleRate?: number;
  encoding?: 'linear16' | 'opus' | 'mulaw';
  channels?: number;
  enablePunctuation?: boolean;
  enableWordTimestamps?: boolean;
  keywords?: string[];
  medicalVocabulary?: boolean;
  interimResults?: boolean;
}

export interface STTStreamEvents {
  onTranscript: (result: TranscriptResult) => void;
  onSpeechFinal?: (result: TranscriptResult) => void;  // Fired when speech_final=true (fast endpointing)
  onUtteranceEnd?: () => void;  // Fired when silence detected after speech
  onError: (error: Error) => void;
  onClose: () => void;
}

export interface STTStream {
  pushAudio(chunk: Buffer): void;
  end(): Promise<TranscriptResult | null>;
  close(): void;
}

export interface ISpeechToText {
  readonly name: string;
  readonly isAvailable: boolean;

  startStream(config: STTConfig, events: STTStreamEvents): Promise<STTStream>;

  isHealthy(): Promise<boolean>;
}

export const DEFAULT_STT_CONFIG: Required<STTConfig> = {
  language: 'en-US',
  model: 'nova-3-medical',
  sampleRate: 16000,
  encoding: 'linear16',
  channels: 1,
  enablePunctuation: true,
  enableWordTimestamps: true,
  keywords: [],
  medicalVocabulary: true,
  interimResults: true,
};

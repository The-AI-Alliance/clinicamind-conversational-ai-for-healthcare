/**
 * Services Module
 *
 * Application services for voice processing and speaker identification.
 */

export {
  VoiceEmbeddingService,
  getVoiceEmbeddingService,
  createMockVoiceEmbeddingService,
  DeepgramEmbeddingProvider,
  MockEmbeddingProvider,
  type IEmbeddingProvider,
  type EmbeddingComparisonResult,
  type VoiceMatchResult,
} from './voice-embedding.service.js';

export {
  SpeakerMatchingService,
  getSpeakerMatchingService,
  type SpeakerIdentificationResult,
  type IdentificationOptions,
  type EnrollmentOptions,
} from './speaker-matching.service.js';

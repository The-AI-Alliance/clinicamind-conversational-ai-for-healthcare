/**
 * Turn Detection Module
 *
 * Provides improved turn detection with:
 * - Transcript validation (Revolut's Lesson #2)
 * - Hesitation detection (Adaptive Turn Detection Phase 1)
 * - Configurable EOT parameters
 */

export { TranscriptValidator } from './transcript-validator.js';
export type {
  TranscriptValidatorConfig,
  TranscriptValidatorEvents,
} from './transcript-validator.js';

export { HesitationDetector } from './hesitation-detector.js';
export type {
  HesitationDetectorConfig,
  HesitationIntent,
  HesitationType,
  HesitationResult,
  HesitationMetrics,
} from './hesitation-detector.js';

export {
  loadConversationPreferences,
  calculateInitialSettings,
  classifyPace,
  wpmToOptimalTTSSpeed,
} from '../adaptive-settings.js';
export type { AdaptiveCallSettings } from '../adaptive-settings.js';

export {
  updateSpeakerPreferences,
  collectCallMetrics,
} from '../preference-learner.js';
export type { CallMetrics } from '../preference-learner.js';

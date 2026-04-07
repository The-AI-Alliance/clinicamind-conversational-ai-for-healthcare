/**
 * Adaptive Settings Loader
 *
 * Phase 2 of Adaptive Turn Detection Plan.
 *
 * Loads and applies conversation preferences for returning callers to optimize
 * turn detection timing and TTS speed from the first utterance.
 *
 * First-time callers get conservative defaults, while returning callers benefit
 * from learned preferences that improve over time.
 */

import { createChildLogger } from '../observability/logger.js';
import {
  VoiceProfile,
  type IConversationPreferences,
  type PreferenceConfidence,
} from '../db/models/voice-profile.model.js';
import { connectMongoDB, isMongoConnected } from '../db/mongoose.js';
import { getConfig } from '../config/config.js';

const logger = createChildLogger({ module: 'adaptive-settings' });

/**
 * Initial settings calculated from preferences
 */
export interface AdaptiveCallSettings {
  /** Initial TTS speed multiplier (0.75-1.3) */
  initialTTSSpeed: number;
  /** Whether to use conservative turn detection (longer delays) */
  conservativeTurnDetection: boolean;
  /**
   * Seconds to add/subtract from endpointing delay based on hesitation type.
   * - cognitive: +1.5s (word-finding pauses are real thinking)
   * - habitual_filler: -0.5s (fillers aren't real hesitations)
   * - mixed/none: 0s (no adjustment)
   */
  endpointingDelayAdjustment: number;
  /** Confidence level in the settings */
  confidenceLevel: PreferenceConfidence;
  /** Source of settings: 'learned' or 'defaults' */
  source: 'learned' | 'defaults';
  /** Raw preferences if available */
  preferences?: IConversationPreferences;
}

/**
 * Default settings for first-time callers
 */
const DEFAULT_SETTINGS: AdaptiveCallSettings = {
  initialTTSSpeed: 1.0,
  conservativeTurnDetection: true, // Conservative by default for healthcare
  endpointingDelayAdjustment: 0,
  confidenceLevel: 'low',
  source: 'defaults',
};

/**
 * Load conversation preferences for a caller.
 *
 * Lookup order:
 * 1. Phone number (primary)
 * 2. Patient ID / MRN (fallback)
 *
 * @param phoneNumber Caller's phone number (E.164 format preferred)
 * @param patientId Optional patient ID / MRN
 * @returns AdaptiveCallSettings with initial TTS speed and turn detection config
 */
export async function loadConversationPreferences(
  phoneNumber: string | undefined,
  patientId?: string
): Promise<AdaptiveCallSettings> {
  try {
    // Ensure MongoDB is connected before querying
    if (!isMongoConnected()) {
      const config = getConfig();
      await connectMongoDB(config.mongodb.url);
    }

    // Try to find VoiceProfile by phone number first
    let profile = null;

    if (phoneNumber) {
      profile = await VoiceProfile.findOne({
        $or: [
          { phoneNumber },
          { alternatePhones: phoneNumber },
        ],
        active: true,
      }).lean();
    }

    // Fallback to patient ID if no phone match
    if (!profile && patientId) {
      profile = await VoiceProfile.findOne({
        patientId,
        relationship: 'patient',
        active: true,
      }).lean();
    }

    // No profile found - return defaults
    if (!profile || !profile.conversationPreferences) {
      logger.debug({
        phoneNumber,
        patientId,
        profileFound: !!profile,
        hasPreferences: !!profile?.conversationPreferences,
      }, 'No conversation preferences found, using defaults');

      return DEFAULT_SETTINGS;
    }

    const prefs = profile.conversationPreferences;
    const settings = calculateInitialSettings(prefs);

    logger.info({
      phoneNumber,
      patientId,
      profileId: profile.profileId,
      avgWPM: prefs.avgWPM,
      preferredTTSSpeed: prefs.preferredTTSSpeed,
      confidence: prefs.confidence,
      sampleCount: prefs.sampleCount,
      needsExtraTime: prefs.needsExtraTime,
      hesitationType: prefs.hesitationType,
      endpointingDelayAdjustment: settings.endpointingDelayAdjustment,
    }, 'Loaded conversation preferences for returning caller');

    return settings;
  } catch (error) {
    logger.warn({ error, phoneNumber, patientId }, 'Failed to load conversation preferences, using defaults');
    return DEFAULT_SETTINGS;
  }
}

/**
 * Calculate initial call settings from learned preferences.
 *
 * Blending strategy based on confidence:
 * - low: 30% learned, 70% defaults
 * - medium: 70% learned, 30% defaults
 * - high: 100% learned
 *
 * @param prefs Conversation preferences from VoiceProfile
 * @returns AdaptiveCallSettings to apply at call start
 */
export function calculateInitialSettings(prefs: IConversationPreferences): AdaptiveCallSettings {
  // Determine blend weight based on confidence
  let learnedWeight: number;
  switch (prefs.confidence) {
    case 'high':
      learnedWeight = 1.0;
      break;
    case 'medium':
      learnedWeight = 0.7;
      break;
    case 'low':
    default:
      learnedWeight = 0.3;
      break;
  }

  // Blend TTS speed: learned vs default (1.0)
  const defaultSpeed = 1.0;
  const blendedSpeed = (learnedWeight * prefs.preferredTTSSpeed) + ((1 - learnedWeight) * defaultSpeed);
  // Clamp to valid range
  const initialTTSSpeed = Math.max(0.75, Math.min(1.3, blendedSpeed));

  // Conservative turn detection for slow speakers or high hesitation.
  // Key insight: habitual fillers (teenager "um" pattern) should NOT trigger
  // conservative mode — those hesitations aren't real processing delays.
  // Cognitive hesitations (elderly word-finding) always force conservative.
  const hesitationType = prefs.hesitationType ?? 'none';
  const highHesitationIsReal =
    prefs.hesitationFrequency > 0.5 && hesitationType !== 'habitual_filler';

  const conservativeTurnDetection =
    prefs.preferredPace === 'slow' ||
    prefs.needsExtraTime ||
    highHesitationIsReal ||
    hesitationType === 'cognitive';

  // Endpointing delay adjustment based on hesitation type
  let endpointingDelayAdjustment = 0;
  if (hesitationType === 'cognitive') {
    endpointingDelayAdjustment = 1.5;   // Long pauses are thinking, not done
  } else if (hesitationType === 'habitual_filler') {
    endpointingDelayAdjustment = -0.5;  // Fillers are verbal tics, respond sooner
  }

  return {
    initialTTSSpeed,
    conservativeTurnDetection,
    endpointingDelayAdjustment,
    confidenceLevel: prefs.confidence,
    source: 'learned',
    preferences: prefs,
  };
}

/**
 * Classify WPM into pace category
 */
export function classifyPace(wpm: number): 'slow' | 'normal' | 'fast' {
  if (wpm < 110) return 'slow';
  if (wpm > 160) return 'fast';
  return 'normal';
}

/**
 * Map WPM to optimal TTS speed
 */
export function wpmToOptimalTTSSpeed(wpm: number): number {
  if (wpm < 110) return 0.75;
  if (wpm < 130) return 0.9;
  if (wpm < 160) return 1.0;
  if (wpm < 190) return 1.15;
  return 1.3;
}

/**
 * Preference Learner
 *
 * Phase 2 of Adaptive Turn Detection Plan.
 *
 * Updates conversation preferences in VoiceProfile after each call using
 * exponential moving average to stabilize preferences over time.
 *
 * Algorithm:
 * - Weight = min(0.1, 1 / (sampleCount + 1))
 * - newAvg = (1 - weight) * currentAvg + weight * callValue
 * - Stabilizes after ~10 calls
 *
 * Confidence levels:
 * - low: 1 call
 * - medium: 2-4 calls
 * - high: 5+ calls
 */

import { createChildLogger } from '../observability/logger.js';
import {
  VoiceProfile,
  type IConversationPreferences,
  type PreferenceConfidence,
  type SpeakingPace,
} from '../db/models/voice-profile.model.js';
import { connectMongoDB, isMongoConnected } from '../db/mongoose.js';
import { getConfig } from '../config/config.js';
import { classifyPace, wpmToOptimalTTSSpeed } from './adaptive-settings.js';
import type { HesitationMetrics } from './turn-detection/hesitation-detector.js';

const logger = createChildLogger({ module: 'preference-learner' });

/**
 * Metrics collected during a call for preference learning
 */
export interface CallMetrics {
  /** WPM samples collected during the call */
  wpmSamples: number[];
  /** Hesitation detection metrics */
  hesitationEvents: HesitationMetrics;
  /** Final TTS speed at call end */
  finalTTSSpeed: number;
  /** Whether user explicitly requested speed change */
  explicitSpeedRequest: boolean;
  /** Call duration in seconds */
  callDurationSeconds?: number;
}

/**
 * Calculate confidence level from sample count
 */
function getConfidenceLevel(sampleCount: number): PreferenceConfidence {
  if (sampleCount >= 5) return 'high';
  if (sampleCount >= 2) return 'medium';
  return 'low';
}

/**
 * Calculate exponential moving average weight
 * Starts at 1.0 for first call, decreases to stabilize
 */
function calculateWeight(sampleCount: number): number {
  // First call gets 100% weight, stabilizes at 10%
  return Math.min(0.1, 1 / (sampleCount + 1));
}

/**
 * Apply exponential moving average
 */
function ema(currentAvg: number, newValue: number, weight: number): number {
  return (1 - weight) * currentAvg + weight * newValue;
}

/**
 * Update speaker preferences after a call.
 *
 * Creates or updates VoiceProfile with learned conversation preferences.
 *
 * @param phoneNumber Caller's phone number
 * @param patientId Optional patient ID / MRN
 * @param metrics Call metrics to learn from
 * @param callId Call ID for logging
 */
export async function updateSpeakerPreferences(
  phoneNumber: string | undefined,
  patientId: string | undefined,
  metrics: CallMetrics,
  callId: string
): Promise<void> {
  // Need at least phone number to track preferences
  if (!phoneNumber) {
    logger.info({ callId }, 'No phone number available, skipping preference update');
    return;
  }

  // Need valid WPM samples
  const validWpmSamples = metrics.wpmSamples.filter(wpm => wpm > 0 && wpm < 300);
  if (validWpmSamples.length === 0) {
    logger.info({ callId, phoneNumber, totalSamples: metrics.wpmSamples.length }, 'No valid WPM samples, skipping preference update');
    return;
  }

  try {
    // Ensure MongoDB is connected
    if (!isMongoConnected()) {
      const config = getConfig();
      await connectMongoDB(config.mongodb.url);
    }
    // Calculate call averages
    const callAvgWPM = validWpmSamples.reduce((a, b) => a + b, 0) / validWpmSamples.length;

    // Calculate hesitation frequency (events per minute)
    const callDurationMinutes = (metrics.callDurationSeconds || 60) / 60;
    const hesitationEventsPerMinute = metrics.hesitationEvents.thinkingPhrasesDetected / callDurationMinutes;

    // Find or create VoiceProfile
    let profile = await VoiceProfile.findOne({
      $or: [
        { phoneNumber },
        { alternatePhones: phoneNumber },
      ],
      active: true,
    });

    if (!profile) {
      // Create new profile with initial preferences
      const newPrefs: IConversationPreferences = {
        preferredPace: classifyPace(callAvgWPM),
        avgWPM: callAvgWPM,
        hesitationFrequency: hesitationEventsPerMinute,
        needsExtraTime: metrics.hesitationEvents.thinkingPhrasesDetected > 0,
        preferredTTSSpeed: metrics.explicitSpeedRequest ? metrics.finalTTSSpeed : wpmToOptimalTTSSpeed(callAvgWPM),
        sampleCount: 1,
        confidence: 'low',
        hesitationType: metrics.hesitationEvents.hesitationType,
        fillerToThinkingRatio: metrics.hesitationEvents.fillerToThinkingRatio,
        updatedAt: new Date(),
      };

      profile = new VoiceProfile({
        profileId: `vp_${phoneNumber}_${Date.now()}`,
        phoneNumber,
        patientId,
        label: patientId ? `Patient ${patientId}` : `Caller ${phoneNumber.slice(-4)}`,
        relationship: patientId ? 'patient' : undefined,
        conversationPreferences: newPrefs,
        callCount: 1,
        callHistory: [callId],
        lastSeenAt: new Date(),
      });

      await profile.save();

      logger.info({
        callId,
        phoneNumber,
        profileId: profile.profileId,
        avgWPM: callAvgWPM,
        hesitationFrequency: hesitationEventsPerMinute,
        preferredTTSSpeed: newPrefs.preferredTTSSpeed,
      }, 'Created new VoiceProfile with initial preferences');

      return;
    }

    // Update existing profile with EMA
    const currentPrefs = profile.conversationPreferences || {
      preferredPace: 'normal' as SpeakingPace,
      avgWPM: 140,
      hesitationFrequency: 0,
      needsExtraTime: false,
      preferredTTSSpeed: 1.0,
      sampleCount: 0,
      confidence: 'low' as PreferenceConfidence,
      updatedAt: new Date(),
    };

    const weight = calculateWeight(currentPrefs.sampleCount);
    const newSampleCount = currentPrefs.sampleCount + 1;

    // Apply EMA to metrics
    const newAvgWPM = ema(currentPrefs.avgWPM, callAvgWPM, weight);
    const newHesitationFreq = ema(currentPrefs.hesitationFrequency, hesitationEventsPerMinute, weight);

    // Calculate optimal TTS speed based on learned WPM
    // If user explicitly requested a speed, factor that in more heavily
    let newTTSSpeed: number;
    if (metrics.explicitSpeedRequest) {
      // User explicitly asked for a speed - weight it more heavily
      newTTSSpeed = ema(currentPrefs.preferredTTSSpeed, metrics.finalTTSSpeed, Math.max(weight, 0.3));
    } else {
      // Calculate from WPM trend
      newTTSSpeed = wpmToOptimalTTSSpeed(newAvgWPM);
      // Blend with previous to smooth transitions
      newTTSSpeed = ema(currentPrefs.preferredTTSSpeed, newTTSSpeed, weight);
    }

    // Update needsExtraTime if hesitation is frequent
    const needsExtraTime = newHesitationFreq > 0.5 || metrics.hesitationEvents.thinkingPhrasesDetected > 1;

    // Update hesitation type: use latest classification since it reflects
    // the cumulative filler/thinking counts from the most recent call.
    // For returning callers, this stabilizes after a few calls as the
    // detector accumulates more data per call.
    const callHesitationType = metrics.hesitationEvents.hesitationType;
    const callFillerRatio = metrics.hesitationEvents.fillerToThinkingRatio;

    // Only update hesitation type if we got a meaningful classification
    const hesitationType = callHesitationType !== 'none'
      ? callHesitationType
      : currentPrefs.hesitationType;

    // EMA the filler ratio if both current and new have values
    const fillerToThinkingRatio = callFillerRatio !== undefined
      ? currentPrefs.fillerToThinkingRatio !== undefined
        ? ema(currentPrefs.fillerToThinkingRatio, callFillerRatio, weight)
        : callFillerRatio
      : currentPrefs.fillerToThinkingRatio;

    const updatedPrefs: IConversationPreferences = {
      preferredPace: classifyPace(newAvgWPM),
      avgWPM: newAvgWPM,
      hesitationFrequency: newHesitationFreq,
      needsExtraTime: needsExtraTime || currentPrefs.needsExtraTime,
      preferredTTSSpeed: Math.max(0.75, Math.min(1.3, newTTSSpeed)),
      sampleCount: newSampleCount,
      confidence: getConfidenceLevel(newSampleCount),
      hesitationType,
      fillerToThinkingRatio,
      updatedAt: new Date(),
    };

    // Update profile
    profile.conversationPreferences = updatedPrefs;
    // Record call appearance (inline since method typing is complex)
    if (!profile.callHistory.includes(callId)) {
      profile.callHistory.push(callId);
      profile.callCount = profile.callHistory.length;
    }
    profile.lastSeenAt = new Date();
    await profile.save();

    logger.info({
      callId,
      phoneNumber,
      profileId: profile.profileId,
      sampleCount: newSampleCount,
      confidence: updatedPrefs.confidence,
      callAvgWPM,
      newAvgWPM: updatedPrefs.avgWPM,
      previousTTSSpeed: currentPrefs.preferredTTSSpeed,
      newTTSSpeed: updatedPrefs.preferredTTSSpeed,
      hesitationFrequency: updatedPrefs.hesitationFrequency,
      needsExtraTime: updatedPrefs.needsExtraTime,
      weight,
    }, 'Updated VoiceProfile conversation preferences');

  } catch (error) {
    logger.warn({ error, callId, phoneNumber }, 'Failed to update speaker preferences');
  }
}

/**
 * Collect call metrics for preference learning.
 * Helper to format metrics before calling updateSpeakerPreferences.
 */
export function collectCallMetrics(
  wpmSamples: number[],
  hesitationMetrics: HesitationMetrics,
  finalTTSSpeed: number,
  forcedSpeedMultiplier: number | null,
  callDurationSeconds?: number
): CallMetrics {
  return {
    wpmSamples,
    hesitationEvents: hesitationMetrics,
    finalTTSSpeed,
    explicitSpeedRequest: forcedSpeedMultiplier !== null,
    callDurationSeconds,
  };
}

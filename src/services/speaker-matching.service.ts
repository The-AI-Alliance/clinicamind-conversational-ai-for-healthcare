/**
 * Speaker Matching Service
 *
 * Orchestrates cross-call speaker identification by combining:
 * - Voice embeddings for acoustic matching
 * - Phone number heuristics for initial identification
 * - Manual labels and relationship data
 *
 * This service is used during calls to identify returning speakers
 * and after calls to verify/update speaker profiles.
 */

import { createChildLogger } from '../observability/logger.js';
import {
  VoiceEmbeddingService,
  getVoiceEmbeddingService,
  type VoiceMatchResult,
} from './voice-embedding.service.js';
import {
  VoiceProfile,
  type IVoiceProfile,
  type SpeakerRelationship,
} from '../db/models/voice-profile.model.js';

const logger = createChildLogger({ module: 'speaker-matching' });

/**
 * Speaker identification result
 */
export interface SpeakerIdentificationResult {
  /** Deepgram speaker ID */
  speakerId: number;

  /** Matched voice profile (if found) */
  profile: IVoiceProfile | null;

  /** Assigned label */
  label: string;

  /** Relationship to patient */
  relationship?: SpeakerRelationship;

  /** Confidence of identification */
  confidence: 'high' | 'medium' | 'low' | 'none';

  /** Source of identification */
  source: 'voice_match' | 'phone_heuristic' | 'patient_lookup' | 'unknown';

  /** Whether this is a new speaker (no prior profile) */
  isNewSpeaker: boolean;
}

/**
 * Options for speaker identification
 */
export interface IdentificationOptions {
  /** Caller's phone number */
  phoneNumber?: string;

  /** Patient ID (if known from appointment lookup) */
  patientId?: string;

  /** Patient name for label generation */
  patientName?: string;

  /** Audio buffer for voice embedding */
  audioBuffer?: Buffer;

  /** Audio sample rate */
  sampleRate?: number;

  /** Skip voice matching (use only heuristics) */
  skipVoiceMatch?: boolean;
}

/**
 * Speaker enrollment options
 */
export interface EnrollmentOptions {
  /** Call ID where enrollment happened */
  callId: string;

  /** Speaker ID from diarization */
  speakerId: number;

  /** Human-readable label */
  label: string;

  /** Relationship to patient */
  relationship?: SpeakerRelationship;

  /** Phone number to associate */
  phoneNumber?: string;

  /** Patient ID to link */
  patientId?: string;

  /** Audio buffer for embedding */
  audioBuffer: Buffer;

  /** Audio sample rate */
  sampleRate?: number;

  /** Audio duration in seconds */
  audioDuration: number;
}

/**
 * Speaker Matching Service
 *
 * Main service for identifying and managing speakers across calls.
 */
export class SpeakerMatchingService {
  private embeddingService: VoiceEmbeddingService;

  constructor(embeddingService?: VoiceEmbeddingService) {
    this.embeddingService = embeddingService ?? getVoiceEmbeddingService();
  }

  /**
   * Identify a speaker during a call
   *
   * Uses a multi-step process:
   * 1. If audio provided, try voice embedding match
   * 2. If phone number provided, check for existing profiles
   * 3. If patient ID provided, check for patient's profile
   * 4. Fall back to numbered label
   */
  async identifySpeaker(
    speakerId: number,
    options: IdentificationOptions
  ): Promise<SpeakerIdentificationResult> {
    logger.debug({
      speakerId,
      hasPhone: !!options.phoneNumber,
      hasPatientId: !!options.patientId,
      hasAudio: !!options.audioBuffer,
    }, 'Identifying speaker');

    // Step 1: Try voice embedding match
    if (options.audioBuffer && !options.skipVoiceMatch) {
      const voiceResult = await this.tryVoiceMatch(speakerId, options);
      if (voiceResult.confidence !== 'none') {
        return voiceResult;
      }
    }

    // Step 2: Try phone number heuristics
    if (options.phoneNumber) {
      const phoneResult = await this.tryPhoneMatch(speakerId, options);
      if (phoneResult.confidence !== 'none') {
        return phoneResult;
      }
    }

    // Step 3: Try patient lookup
    if (options.patientId) {
      const patientResult = await this.tryPatientMatch(speakerId, options);
      if (patientResult.confidence !== 'none') {
        return patientResult;
      }
    }

    // Step 4: Unknown speaker
    return {
      speakerId,
      profile: null,
      label: `Speaker ${speakerId + 1}`,
      confidence: 'none',
      source: 'unknown',
      isNewSpeaker: true,
    };
  }

  /**
   * Try to match speaker using voice embedding
   */
  private async tryVoiceMatch(
    speakerId: number,
    options: IdentificationOptions
  ): Promise<SpeakerIdentificationResult> {
    if (!options.audioBuffer) {
      return this.unknownResult(speakerId);
    }

    try {
      const embedding = await this.embeddingService.generateEmbedding(
        options.audioBuffer,
        options.sampleRate ?? 16000
      );

      const matchResult = await this.embeddingService.findMatchingProfile(embedding, {
        phoneNumber: options.phoneNumber,
        patientId: options.patientId,
      });

      if (matchResult.profile) {
        const confidence = matchResult.isConfidentMatch ? 'high' : 'medium';

        logger.info({
          speakerId,
          profileId: matchResult.profile.profileId,
          label: matchResult.profile.label,
          similarity: matchResult.similarity,
          confidence,
        }, 'Voice match found');

        return {
          speakerId,
          profile: matchResult.profile,
          label: matchResult.profile.label,
          relationship: matchResult.profile.relationship as SpeakerRelationship,
          confidence,
          source: 'voice_match',
          isNewSpeaker: false,
        };
      }
    } catch (error) {
      logger.warn({ error, speakerId }, 'Voice matching failed');
    }

    return this.unknownResult(speakerId);
  }

  /**
   * Try to match speaker using phone number
   */
  private async tryPhoneMatch(
    speakerId: number,
    options: IdentificationOptions
  ): Promise<SpeakerIdentificationResult> {
    if (!options.phoneNumber) {
      return this.unknownResult(speakerId);
    }

    try {
      // Look for profile with this phone number
      const profile = await VoiceProfile.findOne({
        $or: [
          { phoneNumber: options.phoneNumber },
          { alternatePhones: options.phoneNumber },
        ],
        active: true,
      }).lean() as IVoiceProfile | null;

      if (profile) {
        // For phone-based match, assume speaker 0 is the primary caller
        // who owns the phone number
        if (speakerId === 0) {
          logger.info({
            speakerId,
            profileId: profile.profileId,
            label: profile.label,
            source: 'phone_heuristic',
          }, 'Phone match found for primary speaker');

          return {
            speakerId,
            profile,
            label: profile.label,
            relationship: profile.relationship as SpeakerRelationship,
            confidence: 'medium', // Lower confidence than voice match
            source: 'phone_heuristic',
            isNewSpeaker: false,
          };
        }

        // For other speakers, check if they might be family members
        const familyProfiles = await VoiceProfile.find({
          patientId: profile.patientId,
          profileId: { $ne: profile.profileId },
          active: true,
        }).lean() as IVoiceProfile[];

        // Return a generic label for non-primary speakers
        if (familyProfiles.length > 0) {
          return {
            speakerId,
            profile: null,
            label: `Speaker ${speakerId + 1}`,
            confidence: 'low',
            source: 'phone_heuristic',
            isNewSpeaker: true,
          };
        }
      }
    } catch (error) {
      logger.warn({ error, speakerId }, 'Phone matching failed');
    }

    return this.unknownResult(speakerId);
  }

  /**
   * Try to match speaker using patient ID
   */
  private async tryPatientMatch(
    speakerId: number,
    options: IdentificationOptions
  ): Promise<SpeakerIdentificationResult> {
    if (!options.patientId) {
      return this.unknownResult(speakerId);
    }

    try {
      // Look for patient's profile
      const patientProfile = await VoiceProfile.findOne({
        patientId: options.patientId,
        relationship: 'patient',
        active: true,
      }).lean() as IVoiceProfile | null;

      // For speaker 0, assume they're the patient if calling about their appointment
      if (speakerId === 0) {
        if (patientProfile) {
          logger.info({
            speakerId,
            profileId: patientProfile.profileId,
            label: patientProfile.label,
            source: 'patient_lookup',
          }, 'Patient profile found');

          return {
            speakerId,
            profile: patientProfile,
            label: patientProfile.label,
            relationship: 'patient',
            confidence: 'medium',
            source: 'patient_lookup',
            isNewSpeaker: false,
          };
        }

        // No profile yet, but we know this is the patient
        if (options.patientName) {
          return {
            speakerId,
            profile: null,
            label: options.patientName,
            relationship: 'patient',
            confidence: 'low',
            source: 'patient_lookup',
            isNewSpeaker: true,
          };
        }
      }

      // For other speakers, they might be caregivers
      const caregiverProfiles = await VoiceProfile.find({
        patientId: options.patientId,
        relationship: { $in: ['spouse', 'caregiver', 'family_member'] },
        active: true,
      }).lean() as IVoiceProfile[];

      if (caregiverProfiles.length > 0 && speakerId <= caregiverProfiles.length) {
        const caregiver = caregiverProfiles[speakerId - 1];
        if (caregiver) {
          return {
            speakerId,
            profile: caregiver,
            label: caregiver.label,
            relationship: caregiver.relationship as SpeakerRelationship,
            confidence: 'low',
            source: 'patient_lookup',
            isNewSpeaker: false,
          };
        }
      }
    } catch (error) {
      logger.warn({ error, speakerId }, 'Patient matching failed');
    }

    return this.unknownResult(speakerId);
  }

  /**
   * Return unknown speaker result
   */
  private unknownResult(speakerId: number): SpeakerIdentificationResult {
    return {
      speakerId,
      profile: null,
      label: `Speaker ${speakerId + 1}`,
      confidence: 'none',
      source: 'unknown',
      isNewSpeaker: true,
    };
  }

  /**
   * Enroll a new speaker or update existing profile
   */
  async enrollSpeaker(options: EnrollmentOptions): Promise<IVoiceProfile> {
    logger.info({
      callId: options.callId,
      speakerId: options.speakerId,
      label: options.label,
      relationship: options.relationship,
    }, 'Enrolling speaker');

    // Generate embedding
    const embedding = await this.embeddingService.generateEmbedding(
      options.audioBuffer,
      options.sampleRate ?? 16000
    );

    // Check if profile already exists with this phone number
    let existingProfile: IVoiceProfile | null = null;

    if (options.phoneNumber) {
      existingProfile = await VoiceProfile.findOne({
        phoneNumber: options.phoneNumber,
        relationship: options.relationship ?? 'patient',
        active: true,
      }).lean() as IVoiceProfile | null;
    }

    if (existingProfile) {
      // Update existing profile with new embedding
      const updatedProfile = await this.embeddingService.addEmbeddingToProfile(
        existingProfile.profileId,
        embedding,
        options.callId,
        options.audioDuration
      );

      if (updatedProfile) {
        logger.info({
          profileId: updatedProfile.profileId,
          action: 'updated',
        }, 'Updated existing voice profile');
        return updatedProfile;
      }
    }

    // Create new profile
    const profile = await this.embeddingService.createProfile({
      label: options.label,
      phoneNumber: options.phoneNumber,
      patientId: options.patientId,
      relationship: options.relationship,
      embedding,
      callId: options.callId,
      audioDuration: options.audioDuration,
    });

    logger.info({
      profileId: profile.profileId,
      action: 'created',
    }, 'Created new voice profile');

    return profile;
  }

  /**
   * Merge two speaker profiles (same person, different profiles)
   */
  async mergeProfiles(
    primaryProfileId: string,
    secondaryProfileId: string
  ): Promise<IVoiceProfile | null> {
    const primary = await VoiceProfile.findOne({ profileId: primaryProfileId });
    const secondary = await VoiceProfile.findOne({ profileId: secondaryProfileId });

    if (!primary || !secondary) {
      logger.warn({
        primaryProfileId,
        secondaryProfileId,
        primaryFound: !!primary,
        secondaryFound: !!secondary,
      }, 'Cannot merge: profile not found');
      return null;
    }

    // Merge embeddings
    for (const embedding of secondary.embeddings) {
      if (primary.embeddings.length < 10) {
        primary.embeddings.push(embedding);
      }
    }

    // Merge phone numbers
    if (secondary.phoneNumber && !primary.alternatePhones?.includes(secondary.phoneNumber)) {
      primary.alternatePhones = primary.alternatePhones || [];
      primary.alternatePhones.push(secondary.phoneNumber);
    }

    // Merge call history
    for (const callId of secondary.callHistory) {
      if (!primary.callHistory.includes(callId)) {
        primary.callHistory.push(callId);
      }
    }
    primary.callCount = primary.callHistory.length;

    // Recalculate average embedding
    const firstEmbedding = primary.embeddings[0];
    if (primary.embeddings.length > 0 && firstEmbedding) {
      const dim = firstEmbedding.embedding.length;
      const average: number[] = new Array(dim).fill(0);

      for (const sample of primary.embeddings) {
        for (let i = 0; i < dim; i++) {
          const val = sample.embedding[i];
          if (val !== undefined && average[i] !== undefined) {
            average[i] = (average[i] ?? 0) + val;
          }
        }
      }

      for (let i = 0; i < dim; i++) {
        const val = average[i];
        if (val !== undefined) {
          average[i] = val / primary.embeddings.length;
        }
      }

      primary.averageEmbedding = average;
    }

    // Deactivate secondary profile
    secondary.active = false;
    secondary.notes = `Merged into profile ${primaryProfileId}`;
    await secondary.save();

    // Save updated primary
    await primary.save();

    logger.info({
      primaryProfileId,
      secondaryProfileId,
      mergedEmbeddings: primary.embeddings.length,
      mergedCalls: primary.callCount,
    }, 'Merged voice profiles');

    return primary;
  }

  /**
   * Relabel a speaker from a call
   */
  async relabelSpeaker(
    callId: string,
    speakerId: number,
    newLabel: string,
    relationship?: SpeakerRelationship,
    createProfile?: boolean
  ): Promise<{ success: boolean; profileId?: string }> {
    logger.info({
      callId,
      speakerId,
      newLabel,
      relationship,
      createProfile,
    }, 'Relabeling speaker');

    // TODO: Update transcript entries with new label
    // TODO: Optionally create new profile

    return { success: true };
  }

}

// Singleton instance
let speakerMatchingService: SpeakerMatchingService | null = null;

/**
 * Get the speaker matching service singleton
 */
export function getSpeakerMatchingService(): SpeakerMatchingService {
  if (!speakerMatchingService) {
    speakerMatchingService = new SpeakerMatchingService();
  }
  return speakerMatchingService;
}

export default SpeakerMatchingService;

import mongoose, { Schema, Document, Model } from 'mongoose';
import type { HesitationType } from '../../agent/turn-detection/hesitation-detector.js';

/**
 * Relationship types for voice profiles
 */
export type SpeakerRelationship =
  | 'patient'
  | 'spouse'
  | 'caregiver'
  | 'caseworker'
  | 'family_member'
  | 'other';

/**
 * Confidence level for conversation preferences
 * Based on sample count: low (1 call), medium (2-4), high (5+)
 */
export type PreferenceConfidence = 'low' | 'medium' | 'high';

/**
 * Speaking pace classification
 * Based on WPM: slow (<110), normal (110-160), fast (>160)
 */
export type SpeakingPace = 'slow' | 'normal' | 'fast';

// Re-export for consumers that import from this module
export type { HesitationType } from '../../agent/turn-detection/hesitation-detector.js';

/**
 * Conversation preferences learned from past calls
 * Used to optimize turn detection and TTS speed for returning callers
 */
export interface IConversationPreferences {
  /** Classified speaking pace based on avgWPM */
  preferredPace: SpeakingPace;
  /** Historical average words per minute */
  avgWPM: number;
  /** Average hesitation events (thinking phrases) per minute */
  hesitationFrequency: number;
  /** True if caller frequently uses thinking phrases */
  needsExtraTime: boolean;
  /** Preferred TTS speed multiplier (0.75-1.3) */
  preferredTTSSpeed: number;
  /** Number of calls used to calculate preferences */
  sampleCount: number;
  /** Confidence level based on sampleCount */
  confidence: PreferenceConfidence;
  /** Classification of hesitation pattern: habitual fillers vs cognitive delays */
  hesitationType?: HesitationType;
  /** Ratio of filler words to total hesitation events (0-1) */
  fillerToThinkingRatio?: number;
  /** Last time preferences were updated */
  updatedAt: Date;
}

/**
 * Voice embedding sample with metadata
 */
export interface IVoiceEmbeddingSample {
  /** The embedding vector */
  embedding: number[];
  /** Call ID where this sample was captured */
  callId: string;
  /** Timestamp when sample was captured */
  capturedAt: Date;
  /** Duration of audio used for embedding (seconds) */
  duration: number;
  /** Quality score of the embedding (0-1) */
  quality: number;
}

/**
 * Voice profile for cross-call speaker identification
 */
export interface IVoiceProfile extends Document {
  /** Unique profile identifier */
  profileId: string;

  /** Link to patient record (if this is the patient) */
  patientId?: string;

  /** Primary phone number for initial matching */
  phoneNumber?: string;

  /** Additional phone numbers associated with this profile */
  alternatePhones?: string[];

  /** Human-readable label (e.g., "John Smith", "John's Caregiver") */
  label: string;

  /** Relationship to patient */
  relationship?: SpeakerRelationship;

  /** Voice embeddings for speaker matching */
  embeddings: IVoiceEmbeddingSample[];

  /** Average embedding for faster matching */
  averageEmbedding?: number[];

  /** Whether this profile has been verified by a human */
  verified: boolean;

  /** Whether this profile is active */
  active: boolean;

  /** Number of calls where this speaker was identified */
  callCount: number;

  /** List of call IDs where this speaker appeared */
  callHistory: string[];

  /** Last time this speaker was seen */
  lastSeenAt: Date;

  /** Notes about this speaker */
  notes?: string;

  /** Conversation preferences learned from past calls */
  conversationPreferences?: IConversationPreferences;

  /** Timestamps */
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Schema for voice embedding samples
 */
const VoiceEmbeddingSampleSchema = new Schema<IVoiceEmbeddingSample>({
  embedding: { type: [Number], required: true },
  callId: { type: String, required: true },
  capturedAt: { type: Date, required: true },
  duration: { type: Number, required: true },
  quality: { type: Number, required: true, min: 0, max: 1 },
}, { _id: false });

/**
 * Schema for conversation preferences
 */
const ConversationPreferencesSchema = new Schema<IConversationPreferences>({
  preferredPace: {
    type: String,
    enum: ['slow', 'normal', 'fast'],
    default: 'normal',
  },
  avgWPM: { type: Number, default: 140 },
  hesitationFrequency: { type: Number, default: 0 },
  needsExtraTime: { type: Boolean, default: false },
  preferredTTSSpeed: { type: Number, default: 1.0, min: 0.75, max: 1.3 },
  sampleCount: { type: Number, default: 0 },
  confidence: {
    type: String,
    enum: ['low', 'medium', 'high'],
    default: 'low',
  },
  hesitationType: {
    type: String,
    enum: ['habitual_filler', 'cognitive', 'mixed', 'none'],
  },
  fillerToThinkingRatio: { type: Number, min: 0, max: 1 },
  updatedAt: { type: Date, default: Date.now },
}, { _id: false });

/**
 * Voice profile schema
 */
const VoiceProfileSchema = new Schema<IVoiceProfile>({
  profileId: { type: String, required: true, unique: true, index: true },
  patientId: { type: String, sparse: true, index: true },
  phoneNumber: { type: String, sparse: true, index: true },
  alternatePhones: { type: [String], default: [] },
  label: { type: String, required: true },
  relationship: {
    type: String,
    enum: ['patient', 'spouse', 'caregiver', 'caseworker', 'family_member', 'other'],
  },
  embeddings: { type: [VoiceEmbeddingSampleSchema], default: [] },
  averageEmbedding: { type: [Number] },
  verified: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  callCount: { type: Number, default: 0 },
  callHistory: { type: [String], default: [] },
  lastSeenAt: { type: Date },
  notes: { type: String },
  conversationPreferences: { type: ConversationPreferencesSchema },
}, {
  timestamps: true,
  collection: 'voice_profiles',
});

// Compound indexes
VoiceProfileSchema.index({ patientId: 1, relationship: 1 });
VoiceProfileSchema.index({ phoneNumber: 1, active: 1 });
VoiceProfileSchema.index({ lastSeenAt: -1 });

// Text index for search
VoiceProfileSchema.index({ label: 'text', notes: 'text' });

/**
 * Calculate average embedding from samples
 */
VoiceProfileSchema.methods.calculateAverageEmbedding = function(): number[] {
  if (this.embeddings.length === 0) return [];

  const embeddingLength = this.embeddings[0].embedding.length;
  const average = new Array(embeddingLength).fill(0);

  for (const sample of this.embeddings) {
    for (let i = 0; i < embeddingLength; i++) {
      average[i] += sample.embedding[i];
    }
  }

  for (let i = 0; i < embeddingLength; i++) {
    average[i] /= this.embeddings.length;
  }

  return average;
};

/**
 * Add a new embedding sample
 */
VoiceProfileSchema.methods.addEmbedding = function(sample: IVoiceEmbeddingSample): void {
  this.embeddings.push(sample);

  // Keep only the best 10 embeddings based on quality
  if (this.embeddings.length > 10) {
    this.embeddings.sort((a: IVoiceEmbeddingSample, b: IVoiceEmbeddingSample) =>
      b.quality - a.quality
    );
    this.embeddings = this.embeddings.slice(0, 10);
  }

  // Recalculate average
  this.averageEmbedding = this.calculateAverageEmbedding();
};

/**
 * Record a call appearance
 */
VoiceProfileSchema.methods.recordCall = function(callId: string): void {
  if (!this.callHistory.includes(callId)) {
    this.callHistory.push(callId);
    this.callCount = this.callHistory.length;
  }
  this.lastSeenAt = new Date();
};

export const VoiceProfile: Model<IVoiceProfile> = mongoose.model<IVoiceProfile>(
  'VoiceProfile',
  VoiceProfileSchema
);

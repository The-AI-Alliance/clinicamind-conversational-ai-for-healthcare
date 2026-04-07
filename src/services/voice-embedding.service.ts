/**
 * Voice Embedding Service
 *
 * Generates and compares voice embeddings for speaker identification.
 * Supports multiple embedding providers with a pluggable architecture.
 *
 * Embedding providers:
 * - Deepgram Voice ID (recommended for production)
 * - Pyannote (open source, self-hosted)
 * - Resemblyzer (Python, requires microservice)
 * - SpeechBrain (comprehensive, self-hosted)
 */

import { createChildLogger } from '../observability/logger.js';
import { VoiceProfile, type IVoiceProfile } from '../db/models/voice-profile.model.js';
import { getConfig } from '../config/config.js';

const logger = createChildLogger({ module: 'voice-embedding' });

/**
 * Embedding provider interface
 */
export interface IEmbeddingProvider {
  /** Provider name */
  name: string;

  /** Generate embedding from audio */
  generateEmbedding(audioBuffer: Buffer, sampleRate: number): Promise<number[]>;

  /** Get embedding dimension */
  getEmbeddingDimension(): number;

  /** Check if provider is available */
  isAvailable(): Promise<boolean>;
}

/**
 * Embedding comparison result
 */
export interface EmbeddingComparisonResult {
  /** Cosine similarity score (0-1) */
  similarity: number;

  /** Whether the similarity exceeds the threshold */
  isMatch: boolean;

  /** Confidence level of the match */
  confidence: 'high' | 'medium' | 'low';
}

/**
 * Voice match result
 */
export interface VoiceMatchResult {
  /** Matched voice profile (if found) */
  profile: IVoiceProfile | null;

  /** Similarity score */
  similarity: number;

  /** Whether this is a confident match */
  isConfidentMatch: boolean;

  /** All candidates considered (for debugging) */
  candidates: Array<{
    profileId: string;
    label: string;
    similarity: number;
  }>;
}

/**
 * Default embedding provider using Deepgram
 * Note: Deepgram's voice ID API is in beta
 */
class DeepgramEmbeddingProvider implements IEmbeddingProvider {
  name = 'deepgram';
  private apiKey: string;
  private embeddingDimension = 256; // Typical speaker embedding dimension

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async generateEmbedding(audioBuffer: Buffer, sampleRate: number): Promise<number[]> {
    // Deepgram's voice ID API endpoint (beta)
    // For now, we'll use a placeholder that extracts audio features
    // In production, replace with actual Deepgram Voice ID API call

    logger.warn('Deepgram Voice ID not yet implemented, using placeholder');

    // Placeholder: Generate deterministic embedding based on audio characteristics
    // This should be replaced with actual Deepgram API call
    return this.extractAudioFeatures(audioBuffer, sampleRate);
  }

  /**
   * Extract basic audio features as a placeholder embedding
   * Replace this with actual Deepgram Voice ID API in production
   */
  private extractAudioFeatures(audioBuffer: Buffer, sampleRate: number): number[] {
    const samples = new Int16Array(
      audioBuffer.buffer,
      audioBuffer.byteOffset,
      audioBuffer.length / 2
    );

    // Calculate basic audio statistics as placeholder
    const frameSize = Math.floor(sampleRate * 0.025); // 25ms frames
    const features: number[] = [];

    // Extract simple features from audio frames
    for (let i = 0; i < this.embeddingDimension; i++) {
      const frameStart = (i * samples.length) / this.embeddingDimension;
      const frameEnd = Math.min(frameStart + frameSize, samples.length);

      let sum = 0;
      let sumSquares = 0;
      let zeroCrossings = 0;

      for (let j = Math.floor(frameStart); j < frameEnd; j++) {
        const sampleVal = samples[j];
        if (sampleVal === undefined) continue;
        const sample = sampleVal / 32768; // Normalize
        sum += sample;
        sumSquares += sample * sample;
        const prevSample = samples[j - 1];
        if (j > 0 && prevSample !== undefined && Math.sign(sampleVal) !== Math.sign(prevSample)) {
          zeroCrossings++;
        }
      }

      const frameLength = frameEnd - Math.floor(frameStart);
      if (frameLength === 0) continue;
      const mean = sum / frameLength;
      const rms = Math.sqrt(sumSquares / frameLength);
      const zcr = zeroCrossings / frameLength;

      // Combine features into a single value per frame
      features.push(mean * 0.3 + rms * 0.5 + zcr * 0.2);
    }

    // Normalize the feature vector
    const magnitude = Math.sqrt(features.reduce((acc, f) => acc + f * f, 0));
    if (magnitude > 0) {
      for (let i = 0; i < features.length; i++) {
        const feat = features[i];
        if (feat !== undefined) {
          features[i] = feat / magnitude;
        }
      }
    }

    return features;
  }

  getEmbeddingDimension(): number {
    return this.embeddingDimension;
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }
}

/**
 * Mock embedding provider for testing
 */
class MockEmbeddingProvider implements IEmbeddingProvider {
  name = 'mock';
  private embeddingDimension = 128;

  async generateEmbedding(audioBuffer: Buffer, _sampleRate: number): Promise<number[]> {
    // Generate deterministic embedding based on audio hash
    const hash = this.simpleHash(audioBuffer);
    const embedding: number[] = [];

    for (let i = 0; i < this.embeddingDimension; i++) {
      // Use hash to generate pseudo-random but deterministic values
      embedding.push(Math.sin(hash * (i + 1)) * 0.5 + 0.5);
    }

    // Normalize
    const magnitude = Math.sqrt(embedding.reduce((sum, v) => sum + v * v, 0));
    return embedding.map(v => v / magnitude);
  }

  private simpleHash(buffer: Buffer): number {
    let hash = 0;
    for (let i = 0; i < Math.min(buffer.length, 1000); i++) {
      const byte = buffer[i] ?? 0;
      hash = ((hash << 5) - hash) + byte;
      hash = hash & hash;
    }
    return hash;
  }

  getEmbeddingDimension(): number {
    return this.embeddingDimension;
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}

/**
 * Voice Embedding Service
 *
 * Main service for generating and comparing voice embeddings.
 */
export class VoiceEmbeddingService {
  private provider: IEmbeddingProvider;
  private matchThreshold: number;
  private highConfidenceThreshold: number;

  constructor(options?: {
    provider?: IEmbeddingProvider;
    matchThreshold?: number;
    highConfidenceThreshold?: number;
  }) {
    const config = getConfig();

    // Use provided provider or default to Deepgram
    this.provider = options?.provider ??
      new DeepgramEmbeddingProvider(config.deepgram.apiKey);

    // Thresholds for speaker matching
    this.matchThreshold = options?.matchThreshold ?? 0.75;
    this.highConfidenceThreshold = options?.highConfidenceThreshold ?? 0.85;
  }

  /**
   * Generate embedding from audio segment
   */
  async generateEmbedding(
    audioBuffer: Buffer,
    sampleRate: number = 16000
  ): Promise<number[]> {
    try {
      const embedding = await this.provider.generateEmbedding(audioBuffer, sampleRate);

      logger.debug({
        provider: this.provider.name,
        dimension: embedding.length,
        bufferSize: audioBuffer.length,
      }, 'Generated voice embedding');

      return embedding;
    } catch (error) {
      logger.error({ error }, 'Failed to generate voice embedding');
      throw error;
    }
  }

  /**
   * Compare two embeddings using cosine similarity
   */
  compareSpeakers(embedding1: number[], embedding2: number[]): EmbeddingComparisonResult {
    if (embedding1.length !== embedding2.length) {
      throw new Error(
        `Embedding dimension mismatch: ${embedding1.length} vs ${embedding2.length}`
      );
    }

    // Calculate cosine similarity
    let dotProduct = 0;
    let norm1 = 0;
    let norm2 = 0;

    for (let i = 0; i < embedding1.length; i++) {
      const v1 = embedding1[i] ?? 0;
      const v2 = embedding2[i] ?? 0;
      dotProduct += v1 * v2;
      norm1 += v1 * v1;
      norm2 += v2 * v2;
    }

    const similarity = dotProduct / (Math.sqrt(norm1) * Math.sqrt(norm2));

    // Determine confidence level
    let confidence: 'high' | 'medium' | 'low';
    if (similarity >= this.highConfidenceThreshold) {
      confidence = 'high';
    } else if (similarity >= this.matchThreshold) {
      confidence = 'medium';
    } else {
      confidence = 'low';
    }

    return {
      similarity,
      isMatch: similarity >= this.matchThreshold,
      confidence,
    };
  }

  /**
   * Find matching profile from database
   */
  async findMatchingProfile(
    embedding: number[],
    options?: {
      phoneNumber?: string;
      patientId?: string;
      threshold?: number;
      maxCandidates?: number;
    }
  ): Promise<VoiceMatchResult> {
    const threshold = options?.threshold ?? this.matchThreshold;
    const maxCandidates = options?.maxCandidates ?? 50;

    try {
      // Build query to find candidate profiles
      const query: Record<string, unknown> = { active: true };

      // If phone number provided, prioritize profiles with that phone
      if (options?.phoneNumber) {
        query.$or = [
          { phoneNumber: options.phoneNumber },
          { alternatePhones: options.phoneNumber },
        ];
      }

      // If patient ID provided, include profiles linked to that patient
      if (options?.patientId) {
        query.patientId = options.patientId;
      }

      // Fetch candidate profiles
      const candidates = await VoiceProfile.find(query)
        .limit(maxCandidates)
        .lean() as IVoiceProfile[];

      // If no candidates from query, search all active profiles
      if (candidates.length === 0 && !options?.phoneNumber && !options?.patientId) {
        const allCandidates = await VoiceProfile.find({ active: true })
          .sort({ lastSeenAt: -1 })
          .limit(maxCandidates)
          .lean() as IVoiceProfile[];
        candidates.push(...allCandidates);
      }

      // Compare embedding against each candidate
      const results: Array<{
        profile: IVoiceProfile;
        similarity: number;
      }> = [];

      for (const candidate of candidates) {
        // Use average embedding if available, otherwise compare against all samples
        let maxSimilarity = 0;

        if (candidate.averageEmbedding && candidate.averageEmbedding.length > 0) {
          const comparison = this.compareSpeakers(embedding, candidate.averageEmbedding);
          maxSimilarity = comparison.similarity;
        } else {
          // Compare against each embedding sample
          for (const sample of candidate.embeddings) {
            try {
              const comparison = this.compareSpeakers(embedding, sample.embedding);
              maxSimilarity = Math.max(maxSimilarity, comparison.similarity);
            } catch {
              // Skip incompatible embeddings
            }
          }
        }

        if (maxSimilarity >= threshold * 0.8) { // Include near-matches for debugging
          results.push({ profile: candidate, similarity: maxSimilarity });
        }
      }

      // Sort by similarity
      results.sort((a, b) => b.similarity - a.similarity);

      // Build candidate list for debugging
      const candidateList = results.slice(0, 5).map(r => ({
        profileId: r.profile.profileId,
        label: r.profile.label,
        similarity: r.similarity,
      }));

      // Check if top result is a confident match
      const topResult = results[0];
      if (topResult && topResult.similarity >= threshold) {
        logger.info({
          profileId: topResult.profile.profileId,
          label: topResult.profile.label,
          similarity: topResult.similarity,
        }, 'Voice profile match found');

        return {
          profile: topResult.profile,
          similarity: topResult.similarity,
          isConfidentMatch: topResult.similarity >= this.highConfidenceThreshold,
          candidates: candidateList,
        };
      }

      logger.debug({ candidateCount: candidates.length }, 'No voice profile match found');

      return {
        profile: null,
        similarity: topResult?.similarity ?? 0,
        isConfidentMatch: false,
        candidates: candidateList,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to find matching profile');
      throw error;
    }
  }

  /**
   * Create a new voice profile
   */
  async createProfile(options: {
    label: string;
    phoneNumber?: string;
    patientId?: string;
    relationship?: string;
    embedding?: number[];
    callId?: string;
    audioDuration?: number;
  }): Promise<IVoiceProfile> {
    const profileId = `vp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const profile = new VoiceProfile({
      profileId,
      label: options.label,
      phoneNumber: options.phoneNumber,
      patientId: options.patientId,
      relationship: options.relationship,
      embeddings: options.embedding ? [{
        embedding: options.embedding,
        callId: options.callId || 'unknown',
        capturedAt: new Date(),
        duration: options.audioDuration || 0,
        quality: 0.8, // Default quality for initial embedding
      }] : [],
      averageEmbedding: options.embedding,
      verified: false,
      active: true,
      callCount: options.callId ? 1 : 0,
      callHistory: options.callId ? [options.callId] : [],
      lastSeenAt: new Date(),
    });

    await profile.save();

    logger.info({
      profileId,
      label: options.label,
      phoneNumber: options.phoneNumber,
      hasEmbedding: !!options.embedding,
    }, 'Created voice profile');

    return profile;
  }

  /**
   * Add embedding to existing profile
   */
  async addEmbeddingToProfile(
    profileId: string,
    embedding: number[],
    callId: string,
    audioDuration: number,
    quality: number = 0.8
  ): Promise<IVoiceProfile | null> {
    const profile = await VoiceProfile.findOne({ profileId });

    if (!profile) {
      logger.warn({ profileId }, 'Voice profile not found');
      return null;
    }

    // Add new embedding sample
    profile.embeddings.push({
      embedding,
      callId,
      capturedAt: new Date(),
      duration: audioDuration,
      quality,
    });

    // Keep only best embeddings
    if (profile.embeddings.length > 10) {
      profile.embeddings.sort((a, b) => b.quality - a.quality);
      profile.embeddings = profile.embeddings.slice(0, 10);
    }

    // Recalculate average embedding
    const firstEmbedding = profile.embeddings[0];
    if (profile.embeddings.length > 0 && firstEmbedding) {
      const dim = firstEmbedding.embedding.length;
      const average: number[] = new Array(dim).fill(0);

      for (const sample of profile.embeddings) {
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
          average[i] = val / profile.embeddings.length;
        }
      }

      profile.averageEmbedding = average;
    }

    // Update call history
    if (!profile.callHistory.includes(callId)) {
      profile.callHistory.push(callId);
      profile.callCount = profile.callHistory.length;
    }
    profile.lastSeenAt = new Date();

    await profile.save();

    logger.info({
      profileId,
      embeddingCount: profile.embeddings.length,
      callCount: profile.callCount,
    }, 'Added embedding to voice profile');

    return profile;
  }

  /**
   * Get the embedding provider
   */
  getProvider(): IEmbeddingProvider {
    return this.provider;
  }

  /**
   * Check if the service is available
   */
  async isAvailable(): Promise<boolean> {
    return this.provider.isAvailable();
  }
}

// Singleton instance
let voiceEmbeddingService: VoiceEmbeddingService | null = null;

/**
 * Get the voice embedding service singleton
 */
export function getVoiceEmbeddingService(): VoiceEmbeddingService {
  if (!voiceEmbeddingService) {
    voiceEmbeddingService = new VoiceEmbeddingService();
  }
  return voiceEmbeddingService;
}

/**
 * Create a mock embedding service for testing
 * Note: This bypasses config loading for unit tests
 */
export function createMockVoiceEmbeddingService(): VoiceEmbeddingService {
  // Create service with explicit mock provider to avoid config loading
  const service = Object.create(VoiceEmbeddingService.prototype);
  service.provider = new MockEmbeddingProvider();
  service.matchThreshold = 0.75;
  service.highConfidenceThreshold = 0.85;
  return service;
}

export { DeepgramEmbeddingProvider, MockEmbeddingProvider };

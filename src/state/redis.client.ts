import { Redis } from 'ioredis';
import { getConfig } from '../config/config.js';
import { logger } from '../observability/logger.js';

let redisClient: Redis | null = null;

export function getRedisClient(): Redis {
  if (redisClient) {
    return redisClient;
  }

  const config = getConfig();

  redisClient = new Redis(config.redis.url, {
    maxRetriesPerRequest: 3,
    retryStrategy(times: number) {
      const delay = Math.min(times * 100, 3000);
      logger.warn({ times, delay }, 'Redis connection retry');
      return delay;
    },
    reconnectOnError(err: Error) {
      const targetErrors = ['READONLY', 'ECONNRESET', 'ETIMEDOUT'];
      return targetErrors.some((e) => err.message.includes(e));
    },
  });

  redisClient.on('connect', () => {
    logger.info('Redis client connected');
  });

  redisClient.on('ready', () => {
    logger.info('Redis client ready');
  });

  redisClient.on('error', (err: Error) => {
    logger.error({ err }, 'Redis client error');
  });

  redisClient.on('close', () => {
    logger.warn('Redis client connection closed');
  });

  return redisClient;
}

export async function closeRedisClient(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
    logger.info('Redis client closed');
  }
}

/**
 * Speaker information tracked during a call
 */
export interface CallSpeakerInfo {
  /** Deepgram speaker ID (0, 1, 2...) */
  speakerId: number;
  /** Human-readable label (e.g., "Patient", "Caregiver 1") */
  label?: string;
  /** VoiceProfile ID for cross-call identification */
  profileId?: string;
  /** Relationship to patient (if known) */
  relationship?: 'patient' | 'spouse' | 'caregiver' | 'caseworker' | 'family_member' | 'other';
  /** Word count from this speaker */
  wordCount: number;
  /** Total speaking duration in seconds */
  speakingDuration: number;
  /** First time this speaker was detected (seconds from call start) */
  firstSeenAt: number;
  /** Last time this speaker spoke (seconds from call start) */
  lastSeenAt: number;
}

/**
 * Conversation turn with optional speaker diarization
 */
export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  /** Deepgram speaker ID if diarization enabled */
  speakerId?: number;
  /** Human-readable speaker label */
  speakerLabel?: string;
  /** Confidence of transcription */
  confidence?: number;
}

/**
 * Call configuration snapshot - captures the exact settings used for a call
 */
export interface CallConfiguration {
  /** LLM provider and model */
  llm: {
    provider: 'groq' | 'anthropic' | 'openai';
    model: string;
    temperature?: number;
  };
  /** Speech-to-text configuration */
  stt: {
    provider: 'deepgram';
    model: string;
    language: string;
    /** Deepgram Flux end-of-turn threshold (0.3-0.9, healthcare: 0.6-0.8) */
    eotThreshold?: number;
    /** Deepgram Flux end-of-turn timeout in ms (healthcare: 4000-6000) */
    eotTimeoutMs?: number;
  };
  /** Text-to-speech configuration */
  tts: {
    provider: 'cartesia' | 'rime';
    model: string;
    voice: string;
    /** Dynamic speed multiplier (0.75-1.3x based on caller WPM) */
    speed?: number;
  };
  /** Voice activity detection */
  vad: {
    provider: 'silero';
    activationThreshold: number;
    minSpeechDuration: number;
    minSilenceDuration: number;
  };
  /** Noise cancellation */
  noiseCancellation: {
    enabled: boolean;
    provider?: 'krisp';
    mode?: string;
  };
  /** Turn detection mode */
  turnDetection: 'vad' | 'stt' | 'livekit-multilingual';
  /** Speaker diarization */
  diarization?: {
    enabled: boolean;
    provider?: 'deepgram' | 'pyannote';
    mode?: 'cloud' | 'self-hosted';
    minSpeakers?: number;
    maxSpeakers?: number;
  };
  /** Other voice options */
  voiceOptions?: {
    minInterruptionWords?: number;
    minEndpointingDelay?: number;
    maxEndpointingDelay?: number;
    preemptiveGeneration?: boolean;
  };
  /** Dynamic pace matching metrics */
  paceMatching?: {
    /** Caller's average words per minute */
    callerWPM?: number;
    /** Current TTS speed multiplier */
    ttsSpeed?: number;
    /** Whether user explicitly requested speed change */
    forcedSpeed?: boolean;
  };
}

export interface CallState {
  callId: string;
  roomName: string;
  participantId: string;
  phoneNumber: string;
  direction: 'inbound' | 'outbound';
  status: 'ringing' | 'connected' | 'ended';
  startedAt: string;
  connectedAt?: string;
  endedAt?: string;
  patientId?: string;
  appointmentId?: string;
  conversationHistory: ConversationTurn[];
  /** Speaker information tracked via diarization */
  speakers?: Record<number, CallSpeakerInfo>;
  /** Number of unique speakers detected */
  speakerCount?: number;
  /** Call configuration snapshot */
  configuration?: CallConfiguration;
  metadata: Record<string, unknown>;
}

const CALL_STATE_PREFIX = 'call:';
const CALL_STATE_TTL = 60 * 60 * 24; // 24 hours

export async function getCallState(callId: string): Promise<CallState | null> {
  const redis = getRedisClient();
  const data = await redis.get(`${CALL_STATE_PREFIX}${callId}`);

  if (!data) {
    return null;
  }

  return JSON.parse(data) as CallState;
}

export async function setCallState(state: CallState): Promise<void> {
  const redis = getRedisClient();
  await redis.setex(
    `${CALL_STATE_PREFIX}${state.callId}`,
    CALL_STATE_TTL,
    JSON.stringify(state)
  );
}

export async function updateCallState(
  callId: string,
  updates: Partial<CallState>
): Promise<CallState | null> {
  const current = await getCallState(callId);

  if (!current) {
    return null;
  }

  const updated = { ...current, ...updates };
  await setCallState(updated);
  return updated;
}

export async function deleteCallState(callId: string): Promise<void> {
  const redis = getRedisClient();
  await redis.del(`${CALL_STATE_PREFIX}${callId}`);
}

export async function addConversationTurn(
  callId: string,
  turn: CallState['conversationHistory'][number]
): Promise<void> {
  const state = await getCallState(callId);

  if (!state) {
    logger.warn({ callId }, 'Cannot add turn to non-existent call state');
    return;
  }

  state.conversationHistory.push(turn);
  await setCallState(state);
}

const ROOM_CALL_PREFIX = 'room:call:';

export async function mapRoomToCall(roomName: string, callId: string): Promise<void> {
  const redis = getRedisClient();
  await redis.setex(`${ROOM_CALL_PREFIX}${roomName}`, CALL_STATE_TTL, callId);
}

export async function getCallIdByRoom(roomName: string): Promise<string | null> {
  const redis = getRedisClient();
  return redis.get(`${ROOM_CALL_PREFIX}${roomName}`);
}

/**
 * Update speaker information for a call
 */
export async function updateCallSpeakers(
  callId: string,
  speakers: Record<number, CallSpeakerInfo>
): Promise<CallState | null> {
  const state = await getCallState(callId);

  if (!state) {
    logger.warn({ callId }, 'Cannot update speakers for non-existent call state');
    return null;
  }

  state.speakers = speakers;
  state.speakerCount = Object.keys(speakers).length;
  await setCallState(state);
  return state;
}

/**
 * Update a single speaker's information
 */
export async function updateCallSpeaker(
  callId: string,
  speakerId: number,
  speakerInfo: Partial<CallSpeakerInfo>
): Promise<CallState | null> {
  const state = await getCallState(callId);

  if (!state) {
    logger.warn({ callId }, 'Cannot update speaker for non-existent call state');
    return null;
  }

  if (!state.speakers) {
    state.speakers = {};
  }

  const existing = state.speakers[speakerId] || {
    speakerId,
    wordCount: 0,
    speakingDuration: 0,
    firstSeenAt: 0,
    lastSeenAt: 0,
  };

  state.speakers[speakerId] = { ...existing, ...speakerInfo };
  state.speakerCount = Object.keys(state.speakers).length;
  await setCallState(state);
  return state;
}

/**
 * Add a conversation turn with speaker information
 */
export async function addConversationTurnWithSpeaker(
  callId: string,
  turn: ConversationTurn
): Promise<void> {
  const state = await getCallState(callId);

  if (!state) {
    logger.warn({ callId }, 'Cannot add turn to non-existent call state');
    return;
  }

  state.conversationHistory.push(turn);
  await setCallState(state);
}

/**
 * Set speaker label for a specific speaker in a call
 */
export async function setSpeakerLabel(
  callId: string,
  speakerId: number,
  label: string,
  relationship?: CallSpeakerInfo['relationship']
): Promise<CallState | null> {
  return updateCallSpeaker(callId, speakerId, { label, relationship });
}

/**
 * Link a speaker to a voice profile for cross-call identification
 */
export async function linkSpeakerToProfile(
  callId: string,
  speakerId: number,
  profileId: string
): Promise<CallState | null> {
  return updateCallSpeaker(callId, speakerId, { profileId });
}

// ============================================================================
// Queue Helpers for Call Queue System
// ============================================================================

const QUEUE_PENDING = 'queue:calls:pending';
const QUEUE_RETRY = 'queue:calls:retry';
const QUEUE_IN_PROGRESS = 'queue:calls:in_progress';
const RATE_LIMIT_PREFIX = 'ratelimit:';
const WORKER_ACTIVE_PREFIX = 'worker:active:';
const DAILY_ATTEMPTS_PREFIX = 'daily_attempts:';

/**
 * Add a call to the pending queue (sorted by scheduledAt)
 */
export async function addToQueue(
  queueItemId: string,
  scheduledAt: Date,
  priority: number = 5
): Promise<void> {
  const redis = getRedisClient();
  // Score combines priority (inverted, so higher priority = lower score) and time
  // Format: priority * 1e13 + timestamp to ensure priority takes precedence
  const score = (10 - priority) * 1e13 + scheduledAt.getTime();
  await redis.zadd(QUEUE_PENDING, score, queueItemId);
}

/**
 * Move a call to the retry queue
 */
export async function addToRetryQueue(
  queueItemId: string,
  nextRetryAt: Date
): Promise<void> {
  const redis = getRedisClient();
  await redis.zadd(QUEUE_RETRY, nextRetryAt.getTime(), queueItemId);
}

/**
 * Get next batch of calls ready to process
 * Returns calls from both pending and retry queues that are due
 */
export async function getReadyQueueItems(limit: number): Promise<string[]> {
  const redis = getRedisClient();
  const now = Date.now();

  // Get items from pending queue (score <= now)
  const pendingItems = await redis.zrangebyscore(QUEUE_PENDING, 0, now, 'LIMIT', 0, limit);

  // Get items from retry queue (nextRetryAt <= now)
  const retryItems = await redis.zrangebyscore(QUEUE_RETRY, 0, now, 'LIMIT', 0, limit);

  // Combine and dedupe
  const items = [...new Set([...pendingItems, ...retryItems])];
  return items.slice(0, limit);
}

/**
 * Remove item from pending/retry queues and add to in-progress set
 */
export async function markQueueItemInProgress(queueItemId: string): Promise<boolean> {
  const redis = getRedisClient();

  // Remove from pending and retry queues
  await redis.zrem(QUEUE_PENDING, queueItemId);
  await redis.zrem(QUEUE_RETRY, queueItemId);

  // Add to in-progress set with TTL (auto-cleanup after 1 hour)
  const key = `${QUEUE_IN_PROGRESS}:${queueItemId}`;
  await redis.setex(key, 3600, Date.now().toString());

  return true;
}

/**
 * Remove item from in-progress set
 */
export async function clearQueueItemInProgress(queueItemId: string): Promise<void> {
  const redis = getRedisClient();
  await redis.del(`${QUEUE_IN_PROGRESS}:${queueItemId}`);
}

/**
 * Get queue statistics
 */
export async function getQueueStats(): Promise<{
  pendingCount: number;
  retryCount: number;
  inProgressCount: number;
}> {
  const redis = getRedisClient();

  const [pendingCount, retryCount] = await Promise.all([
    redis.zcard(QUEUE_PENDING),
    redis.zcard(QUEUE_RETRY),
  ]);

  // Count in-progress items (keys matching pattern)
  const inProgressKeys = await redis.keys(`${QUEUE_IN_PROGRESS}:*`);

  return {
    pendingCount,
    retryCount,
    inProgressCount: inProgressKeys.length,
  };
}

/**
 * Remove item from all queues
 */
export async function removeFromAllQueues(queueItemId: string): Promise<void> {
  const redis = getRedisClient();
  await Promise.all([
    redis.zrem(QUEUE_PENDING, queueItemId),
    redis.zrem(QUEUE_RETRY, queueItemId),
    redis.del(`${QUEUE_IN_PROGRESS}:${queueItemId}`),
  ]);
}

// ============================================================================
// Rate Limiting Helpers
// ============================================================================

/**
 * Check and increment rate limit counter
 * Returns true if within limit, false if rate limited
 */
export async function checkRateLimit(
  provider: string,
  maxPerMinute: number
): Promise<boolean> {
  const redis = getRedisClient();
  const minute = Math.floor(Date.now() / 60000);
  const key = `${RATE_LIMIT_PREFIX}${provider}:${minute}`;

  const count = await redis.incr(key);

  // Set TTL on first increment
  if (count === 1) {
    await redis.expire(key, 120); // Keep for 2 minutes to handle minute boundaries
  }

  return count <= maxPerMinute;
}

/**
 * Get current rate limit usage
 */
export async function getRateLimitUsage(provider: string): Promise<number> {
  const redis = getRedisClient();
  const minute = Math.floor(Date.now() / 60000);
  const key = `${RATE_LIMIT_PREFIX}${provider}:${minute}`;

  const count = await redis.get(key);
  return count ? parseInt(count, 10) : 0;
}

// ============================================================================
// Worker Active Call Tracking
// ============================================================================

/**
 * Get or set worker's active call count
 */
export async function getWorkerActiveCalls(workerId: string): Promise<number> {
  const redis = getRedisClient();
  const key = `${WORKER_ACTIVE_PREFIX}${workerId}`;
  const count = await redis.get(key);
  return count ? parseInt(count, 10) : 0;
}

export async function incrementWorkerActiveCalls(workerId: string): Promise<number> {
  const redis = getRedisClient();
  const key = `${WORKER_ACTIVE_PREFIX}${workerId}`;
  const count = await redis.incr(key);
  await redis.expire(key, 3600); // Auto-cleanup after 1 hour
  return count;
}

export async function decrementWorkerActiveCalls(workerId: string): Promise<number> {
  const redis = getRedisClient();
  const key = `${WORKER_ACTIVE_PREFIX}${workerId}`;
  const count = await redis.decr(key);
  // Ensure non-negative
  if (count < 0) {
    await redis.set(key, '0');
    return 0;
  }
  return count;
}

// ============================================================================
// Daily Attempt Tracking
// ============================================================================

/**
 * Get daily attempt count for a patient
 */
export async function getDailyAttempts(patientId: string): Promise<number> {
  const redis = getRedisClient();
  const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const key = `${DAILY_ATTEMPTS_PREFIX}${today}:${patientId}`;

  const count = await redis.get(key);
  return count ? parseInt(count, 10) : 0;
}

/**
 * Increment daily attempt count for a patient
 */
export async function incrementDailyAttempts(patientId: string): Promise<number> {
  const redis = getRedisClient();
  const today = new Date().toISOString().split('T')[0];
  const key = `${DAILY_ATTEMPTS_PREFIX}${today}:${patientId}`;

  const count = await redis.incr(key);

  // Set TTL to end of day + buffer (expire at midnight + 1 hour)
  if (count === 1) {
    const now = new Date();
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    const ttl = Math.ceil((endOfDay.getTime() - now.getTime()) / 1000) + 3600;
    await redis.expire(key, ttl);
  }

  return count;
}

/**
 * Get total daily call count
 */
export async function getTotalDailyCalls(): Promise<number> {
  const redis = getRedisClient();
  const today = new Date().toISOString().split('T')[0];
  const key = `${DAILY_ATTEMPTS_PREFIX}${today}:total`;

  const count = await redis.get(key);
  return count ? parseInt(count, 10) : 0;
}

/**
 * Increment total daily call count
 */
export async function incrementTotalDailyCalls(): Promise<number> {
  const redis = getRedisClient();
  const today = new Date().toISOString().split('T')[0];
  const key = `${DAILY_ATTEMPTS_PREFIX}${today}:total`;

  const count = await redis.incr(key);

  if (count === 1) {
    const now = new Date();
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    const ttl = Math.ceil((endOfDay.getTime() - now.getTime()) / 1000) + 3600;
    await redis.expire(key, ttl);
  }

  return count;
}

// ============================================================================
// Call Status Pub/Sub for Real-time Updates
// ============================================================================

const CALL_STATUS_CHANNEL = 'call:status';

export type CallStatusEvent = {
  callId: string;
  queueItemId?: string;
  event: 'ringing' | 'connected' | 'speaking' | 'ended' | 'failed';
  timestamp: number;
  data?: Record<string, unknown>;
};

/**
 * Publish call status event
 */
export async function publishCallStatus(event: CallStatusEvent): Promise<void> {
  const redis = getRedisClient();
  await redis.publish(`${CALL_STATUS_CHANNEL}:${event.callId}`, JSON.stringify(event));
  // Also publish to global channel for dashboard monitoring
  await redis.publish(CALL_STATUS_CHANNEL, JSON.stringify(event));
}

/**
 * Subscribe to call status events (for a specific call)
 */
export function subscribeToCallStatus(
  callId: string,
  callback: (event: CallStatusEvent) => void
): () => void {
  const redis = getRedisClient().duplicate();
  const channel = `${CALL_STATUS_CHANNEL}:${callId}`;

  redis.subscribe(channel, (err) => {
    if (err) {
      logger.error({ err, callId }, 'Failed to subscribe to call status');
    }
  });

  redis.on('message', (_ch, message) => {
    try {
      const event = JSON.parse(message) as CallStatusEvent;
      callback(event);
    } catch {
      // Ignore parse errors
    }
  });

  return () => {
    redis.unsubscribe(channel);
    redis.quit();
  };
}

/**
 * Subscribe to all call status events (for dashboard)
 */
export function subscribeToAllCallStatus(
  callback: (event: CallStatusEvent) => void
): () => void {
  const redis = getRedisClient().duplicate();

  redis.subscribe(CALL_STATUS_CHANNEL, (err) => {
    if (err) {
      logger.error({ err }, 'Failed to subscribe to all call status');
    }
  });

  redis.on('message', (_ch, message) => {
    try {
      const event = JSON.parse(message) as CallStatusEvent;
      callback(event);
    } catch {
      // Ignore parse errors
    }
  });

  return () => {
    redis.unsubscribe(CALL_STATUS_CHANNEL);
    redis.quit();
  };
}

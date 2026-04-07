import { Call, type ICall, type ITranscriptEntry, type ITranscriptWord, type CallOutcome, type CallDirection } from './models/call.model.js';
import { connectMongoDB, isMongoConnected } from './mongoose.js';
import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';
import type { CallState, CallSpeakerInfo } from '../state/redis.client.js';

const logger = createChildLogger({ module: 'call-service' });

/**
 * Ensure MongoDB is connected before any database operations
 */
async function ensureMongoConnection(): Promise<void> {
  if (!isMongoConnected()) {
    const config = getConfig();
    await connectMongoDB(config.mongodb.url);
  }
}

/**
 * Metrics collected during a call
 */
export interface CallMetrics {
  totalTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  avgLLMLatency?: number;
  avgTTSLatency?: number;
  avgSTTLatency?: number;
  interruptionCount?: number;
  silencePercentage?: number;
  turnCount?: number;
}

/**
 * Convert Redis call state to MongoDB call document
 */
function convertCallStateToDocument(
  callState: CallState,
  options?: {
    audioUrl?: string;
    recordingDuration?: number;
    outcome?: CallOutcome;
    metrics?: CallMetrics;
  }
): Partial<ICall> {
  const startTime = new Date(callState.startedAt);
  const endTime = callState.endedAt ? new Date(callState.endedAt) : new Date();
  const durationSeconds = Math.floor((endTime.getTime() - startTime.getTime()) / 1000);

  // Build speaker lookup from call state
  const speakerLookup: Record<number, CallSpeakerInfo> = callState.speakers || {};

  // Convert conversation history to transcript format
  const transcript: ITranscriptEntry[] = (callState.conversationHistory || []).map((turn, index) => {
    const turnTime = new Date(turn.timestamp);
    const secondsFromStart = Math.floor((turnTime.getTime() - startTime.getTime()) / 1000);

    // Get speaker info from diarization if available
    let speakerId: number | undefined;
    let speakerLabel: string | undefined;
    let speakerProfileId: string | undefined;

    if (turn.role === 'user') {
      // Use speaker info from conversation turn if available
      speakerId = turn.speakerId;
      speakerLabel = turn.speakerLabel;

      // If we have speaker lookup, get profile ID
      if (speakerId !== undefined && speakerLookup[speakerId]) {
        const lookupInfo = speakerLookup[speakerId];
        if (lookupInfo) {
          speakerLabel = speakerLabel || lookupInfo.label;
          speakerProfileId = lookupInfo.profileId;
        }
      }
    }

    return {
      id: `turn-${index}`,
      timestamp: secondsFromStart,
      speaker: turn.role === 'assistant' ? 'agent' : 'caller',
      speakerId,
      speakerLabel,
      speakerProfileId,
      text: turn.content,
      confidence: turn.confidence,
    };
  });

  // Use provided metrics or defaults
  const metrics = options?.metrics || {};

  return {
    callId: callState.callId,
    roomName: callState.roomName,
    startTime,
    endTime,
    duration: durationSeconds,
    callerPhone: callState.phoneNumber || 'unknown',
    direction: (callState.direction || 'inbound') as CallDirection,
    patientId: callState.patientId,
    patientName: callState.metadata?.patientName as string | undefined,
    appointmentDate: callState.metadata?.appointmentDate as string | undefined,
    providerName: callState.metadata?.providerName as string | undefined,
    agentId: callState.metadata?.agentId as string || 'livekit-agent',
    agentName: callState.metadata?.agentName as string || 'Luna',
    outcome: options?.outcome || 'confirmed',
    hasRecording: !!options?.audioUrl,
    audioUrl: options?.audioUrl,
    recordingDuration: options?.recordingDuration,
    transcript,
    toolCalls: [],
    metrics: {
      totalTokens: metrics.totalTokens || 0,
      promptTokens: metrics.promptTokens || 0,
      completionTokens: metrics.completionTokens || 0,
      avgLLMLatency: metrics.avgLLMLatency || 0,
      avgTTSLatency: metrics.avgTTSLatency || 0,
      avgSTTLatency: metrics.avgSTTLatency || 0,
      interruptionCount: metrics.interruptionCount || 0,
      silencePercentage: metrics.silencePercentage || 0,
      turnCount: metrics.turnCount || transcript.length,
    },
    metadata: {
      ...callState.metadata,
      // Include speaker information in metadata
      speakers: callState.speakers,
      speakerCount: callState.speakerCount,
      // Include configuration snapshot
      configuration: callState.configuration,
    },
    tags: [],
  };
}

/**
 * Persist a call from Redis state to MongoDB
 */
export async function persistCall(
  callState: CallState,
  options?: {
    audioUrl?: string;
    recordingDuration?: number;
    outcome?: CallOutcome;
    metrics?: CallMetrics;
  }
): Promise<ICall | null> {
  try {
    await ensureMongoConnection();

    const callData = convertCallStateToDocument(callState, options);

    logger.info({ callId: callState.callId }, 'Persisting call to MongoDB');

    // Upsert to handle cases where call might already exist
    const call = await Call.findOneAndUpdate(
      { callId: callState.callId },
      { $set: callData },
      { upsert: true, new: true }
    );

    logger.info(
      { callId: call.callId, duration: call.duration, transcript: call.transcript.length },
      'Call persisted to MongoDB'
    );

    return call;
  } catch (error) {
    logger.error({ error, callId: callState.callId }, 'Failed to persist call to MongoDB');
    return null;
  }
}

/**
 * Update an existing call's recording info
 */
export async function updateCallRecording(
  callId: string,
  audioUrl: string,
  recordingDuration?: number
): Promise<void> {
  try {
    await ensureMongoConnection();

    await Call.updateOne(
      { callId },
      {
        $set: {
          hasRecording: true,
          audioUrl,
          recordingDuration,
        },
      }
    );

    logger.info({ callId, audioUrl }, 'Call recording info updated');
  } catch (error) {
    logger.error({ error, callId }, 'Failed to update call recording info');
  }
}

/**
 * Get call history with pagination
 */
export async function getCallHistory(options: {
  limit?: number;
  offset?: number;
  status?: CallOutcome;
  startDate?: Date;
  endDate?: Date;
}): Promise<{ calls: ICall[]; total: number }> {
  await ensureMongoConnection();

  const { limit = 20, offset = 0, status, startDate, endDate } = options;

  const query: Record<string, unknown> = {};

  if (status) {
    query.outcome = status;
  }

  if (startDate || endDate) {
    query.startTime = {};
    if (startDate) {
      (query.startTime as Record<string, Date>).$gte = startDate;
    }
    if (endDate) {
      (query.startTime as Record<string, Date>).$lte = endDate;
    }
  }

  const [calls, total] = await Promise.all([
    Call.find(query)
      .sort({ startTime: -1 })
      .skip(offset)
      .limit(limit)
      .lean(),
    Call.countDocuments(query),
  ]);

  return { calls: calls as ICall[], total };
}

/**
 * Get a single call by ID
 */
export async function getCallById(callId: string): Promise<ICall | null> {
  await ensureMongoConnection();
  return Call.findOne({ callId }).lean() as Promise<ICall | null>;
}

/**
 * Update speaker label in a call's transcript
 */
export async function updateSpeakerLabel(
  callId: string,
  speakerId: number,
  newLabel: string,
  profileId?: string
): Promise<ICall | null> {
  try {
    await ensureMongoConnection();

    const call = await Call.findOne({ callId });
    if (!call) {
      logger.warn({ callId }, 'Call not found for speaker label update');
      return null;
    }

    // Update all transcript entries with this speaker ID
    let updated = false;
    for (const entry of call.transcript) {
      if (entry.speakerId === speakerId) {
        entry.speakerLabel = newLabel;
        if (profileId) {
          entry.speakerProfileId = profileId;
        }
        updated = true;
      }
    }

    // Also update speaker info in metadata
    const metaSpeakers = call.metadata?.speakers as Record<number, { label?: string; profileId?: string }> | undefined;
    if (metaSpeakers && metaSpeakers[speakerId]) {
      const speakerMeta = metaSpeakers[speakerId];
      if (speakerMeta) {
        speakerMeta.label = newLabel;
        if (profileId) {
          speakerMeta.profileId = profileId;
        }
        call.markModified('metadata');
      }
    }

    if (updated) {
      await call.save();
      logger.info({ callId, speakerId, newLabel }, 'Speaker label updated');
    }

    return call;
  } catch (error) {
    logger.error({ error, callId, speakerId }, 'Failed to update speaker label');
    return null;
  }
}

/**
 * Get calls where a specific voice profile appears
 */
export async function getCallsBySpeakerProfile(
  profileId: string,
  options?: { limit?: number; offset?: number }
): Promise<{ calls: ICall[]; total: number }> {
  await ensureMongoConnection();

  const limit = options?.limit ?? 20;
  const offset = options?.offset ?? 0;

  const query = {
    'transcript.speakerProfileId': profileId,
  };

  const [calls, total] = await Promise.all([
    Call.find(query)
      .sort({ startTime: -1 })
      .skip(offset)
      .limit(limit)
      .lean(),
    Call.countDocuments(query),
  ]);

  return { calls: calls as ICall[], total };
}

/**
 * Get speaker statistics for a call
 */
export async function getCallSpeakerStats(callId: string): Promise<{
  speakers: Array<{
    speakerId: number;
    label: string;
    profileId?: string;
    wordCount: number;
    turnCount: number;
    speakingDuration?: number;
  }>;
  totalSpeakers: number;
} | null> {
  await ensureMongoConnection();

  const call = await Call.findOne({ callId }).lean();
  if (!call) {
    return null;
  }

  // Aggregate speaker stats from transcript
  const speakerStats = new Map<number, {
    speakerId: number;
    label: string;
    profileId?: string;
    wordCount: number;
    turnCount: number;
  }>();

  for (const entry of call.transcript) {
    if (entry.speakerId !== undefined && entry.speaker === 'caller') {
      let stats = speakerStats.get(entry.speakerId);
      if (!stats) {
        stats = {
          speakerId: entry.speakerId,
          label: entry.speakerLabel || `Speaker ${entry.speakerId + 1}`,
          profileId: entry.speakerProfileId,
          wordCount: 0,
          turnCount: 0,
        };
        speakerStats.set(entry.speakerId, stats);
      }
      stats.wordCount += entry.text.split(/\s+/).length;
      stats.turnCount += 1;
      if (entry.speakerLabel) stats.label = entry.speakerLabel;
      if (entry.speakerProfileId) stats.profileId = entry.speakerProfileId;
    }
  }

  // Merge with metadata speakers if available
  if (call.metadata?.speakers) {
    for (const [idStr, info] of Object.entries(call.metadata.speakers as Record<string, CallSpeakerInfo>)) {
      const id = parseInt(idStr, 10);
      let stats = speakerStats.get(id);
      if (!stats) {
        stats = {
          speakerId: id,
          label: info.label || `Speaker ${id + 1}`,
          profileId: info.profileId,
          wordCount: info.wordCount || 0,
          turnCount: 0,
        };
        speakerStats.set(id, stats);
      } else {
        // Prefer metadata values
        if (info.label) stats.label = info.label;
        if (info.profileId) stats.profileId = info.profileId;
        if (info.wordCount) stats.wordCount = info.wordCount;
      }
    }
  }

  return {
    speakers: Array.from(speakerStats.values()),
    totalSpeakers: speakerStats.size,
  };
}

/**
 * Get recent calls for dashboard stats
 */
export async function getRecentCallStats(hoursAgo = 24): Promise<{
  totalCalls: number;
  completedCalls: number;
  avgDuration: number;
  outcomes: Record<string, number>;
}> {
  await ensureMongoConnection();

  const startDate = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);

  const stats = await Call.aggregate([
    { $match: { startTime: { $gte: startDate } } },
    {
      $group: {
        _id: null,
        totalCalls: { $sum: 1 },
        completedCalls: {
          $sum: { $cond: [{ $ne: ['$outcome', 'in_progress'] }, 1, 0] },
        },
        avgDuration: { $avg: '$duration' },
      },
    },
  ]);

  const outcomes = await Call.aggregate([
    { $match: { startTime: { $gte: startDate } } },
    { $group: { _id: '$outcome', count: { $sum: 1 } } },
  ]);

  const outcomeMap: Record<string, number> = {};
  for (const o of outcomes) {
    outcomeMap[o._id as string] = o.count;
  }

  return {
    totalCalls: stats[0]?.totalCalls || 0,
    completedCalls: stats[0]?.completedCalls || 0,
    avgDuration: Math.round(stats[0]?.avgDuration || 0),
    outcomes: outcomeMap,
  };
}

/**
 * Call Queue Service
 *
 * Manages the outbound call queue with Redis for fast operations
 * and MongoDB for persistence.
 */

import { randomUUID } from 'crypto';
import { createChildLogger } from '../observability/logger.js';
import { getConfig } from '../config/config.js';
import {
  CallQueueItem,
  ICallQueueItem,
  CallQueueStatus,
} from '../db/models/call-queue.model.js';
import { CallDisposition } from '../db/models/call.model.js';
import {
  addToQueue,
  addToRetryQueue,
  getReadyQueueItems,
  markQueueItemInProgress,
  clearQueueItemInProgress,
  removeFromAllQueues,
  getQueueStats as getRedisQueueStats,
  getDailyAttempts,
  incrementDailyAttempts,
  getTotalDailyCalls,
  incrementTotalDailyCalls,
  publishCallStatus,
} from '../state/redis.client.js';

const logger = createChildLogger({ module: 'call-queue-service' });

/**
 * Input for creating a new queue item
 */
export interface EnqueueCallInput {
  patientId: string;
  patientPhone: string;
  patientName: string;
  appointmentId?: string;
  appointmentDate?: string;
  appointmentTime?: string;
  providerId?: string;
  providerName?: string;
  priority?: number;
  scheduledAt?: Date;
  notBefore?: Date;
  notAfter?: Date;
  campaignId?: string;
  retryPolicyId?: string;
  maxAttempts?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Queue statistics
 */
export interface QueueStats {
  pending: number;
  retry: number;
  inProgress: number;
  completed: number;
  failed: number;
  exhausted: number;
  todayTotal: number;
  todayRemaining: number;
}

/**
 * Call Queue Service - singleton
 */
class CallQueueService {
  private config = getConfig();

  /**
   * Add a call to the queue
   */
  async enqueueCall(input: EnqueueCallInput): Promise<ICallQueueItem> {
    const queueItemId = `qi_${randomUUID()}`;
    const scheduledAt = input.scheduledAt || new Date();

    // Check daily limits for this patient
    const dailyAttempts = await getDailyAttempts(input.patientId);
    if (dailyAttempts >= this.config.retryLimits.maxDailyAttemptsPerPatient) {
      logger.warn({
        patientId: input.patientId,
        dailyAttempts,
        maxAllowed: this.config.retryLimits.maxDailyAttemptsPerPatient,
      }, 'Patient daily attempt limit reached');
      throw new Error('Daily attempt limit reached for this patient');
    }

    // Check total daily calls
    const totalToday = await getTotalDailyCalls();
    if (totalToday >= this.config.retryLimits.maxTotalDailyCalls) {
      logger.warn({
        totalToday,
        maxAllowed: this.config.retryLimits.maxTotalDailyCalls,
      }, 'Total daily call limit reached');
      throw new Error('Total daily call limit reached');
    }

    // Create MongoDB document
    const queueItem = new CallQueueItem({
      queueItemId,
      campaignId: input.campaignId,
      patientId: input.patientId,
      patientPhone: input.patientPhone,
      patientName: input.patientName,
      appointmentId: input.appointmentId,
      appointmentDate: input.appointmentDate,
      appointmentTime: input.appointmentTime,
      providerId: input.providerId,
      providerName: input.providerName,
      status: 'pending',
      priority: input.priority ?? 5,
      scheduledAt,
      notBefore: input.notBefore,
      notAfter: input.notAfter,
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? 3,
      retryPolicyId: input.retryPolicyId,
      metadata: input.metadata ?? {},
    });

    await queueItem.save();

    // Add to Redis queue
    await addToQueue(queueItemId, scheduledAt, input.priority ?? 5);

    logger.info({
      queueItemId,
      patientId: input.patientId,
      scheduledAt,
      priority: input.priority ?? 5,
    }, 'Call enqueued');

    return queueItem;
  }

  /**
   * Enqueue multiple calls (batch operation)
   */
  async enqueueBatch(inputs: EnqueueCallInput[]): Promise<{
    success: ICallQueueItem[];
    failed: { input: EnqueueCallInput; error: string }[];
  }> {
    const success: ICallQueueItem[] = [];
    const failed: { input: EnqueueCallInput; error: string }[] = [];

    for (const input of inputs) {
      try {
        const item = await this.enqueueCall(input);
        success.push(item);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        failed.push({ input, error: message });
        logger.warn({
          patientId: input.patientId,
          error: message,
        }, 'Failed to enqueue call');
      }
    }

    logger.info({
      total: inputs.length,
      success: success.length,
      failed: failed.length,
    }, 'Batch enqueue completed');

    return { success, failed };
  }

  /**
   * Get next batch of calls ready to process
   */
  async dequeueNextBatch(size: number): Promise<ICallQueueItem[]> {
    // Get ready item IDs from Redis
    const queueItemIds = await getReadyQueueItems(size);

    if (queueItemIds.length === 0) {
      return [];
    }

    // Fetch full documents from MongoDB
    const items = await CallQueueItem.find({
      queueItemId: { $in: queueItemIds },
      status: { $in: ['pending', 'retry_pending'] },
    }).sort({ priority: -1, scheduledAt: 1 });

    // Filter out items that are past their notAfter time
    const now = new Date();
    const validItems = items.filter(item => {
      if (item.notAfter && item.notAfter < now) {
        // Mark as exhausted
        this.markExhausted(item.queueItemId, 'Past call window');
        return false;
      }
      return true;
    });

    return validItems;
  }

  /**
   * Mark a queue item as in progress (being called)
   */
  async markInProgress(queueItemId: string, callId: string): Promise<ICallQueueItem | null> {
    // Update Redis
    await markQueueItemInProgress(queueItemId);

    // Update MongoDB
    const item = await CallQueueItem.findOneAndUpdate(
      { queueItemId, status: { $in: ['pending', 'retry_pending'] } },
      {
        $set: {
          status: 'in_progress',
          callId,
          lastAttemptAt: new Date(),
        },
        $inc: { attemptCount: 1 },
      },
      { new: true }
    );

    if (item) {
      // Increment daily attempt counters
      await incrementDailyAttempts(item.patientId);
      await incrementTotalDailyCalls();

      // Publish status event
      await publishCallStatus({
        callId,
        queueItemId,
        event: 'ringing',
        timestamp: Date.now(),
      });

      logger.info({
        queueItemId,
        callId,
        attemptCount: item.attemptCount,
      }, 'Queue item marked in progress');
    }

    return item;
  }

  /**
   * Complete a call with disposition
   */
  async completeCall(
    queueItemId: string,
    disposition: CallDisposition,
    callId?: string,
    durationSeconds?: number,
    error?: string
  ): Promise<{
    item: ICallQueueItem | null;
    shouldRetry: boolean;
    nextRetryAt?: Date;
  }> {
    // Get current item
    const item = await CallQueueItem.findOne({ queueItemId });
    if (!item) {
      logger.warn({ queueItemId }, 'Queue item not found for completion');
      return { item: null, shouldRetry: false };
    }

    // Record attempt in history
    const attemptRecord = {
      attemptNumber: item.attemptCount,
      callId,
      disposition,
      timestamp: new Date(),
      durationSeconds,
      error,
    };

    // Clear from in-progress
    await clearQueueItemInProgress(queueItemId);

    // Publish status event
    await publishCallStatus({
      callId: callId || item.callId || queueItemId,
      queueItemId,
      event: 'ended',
      timestamp: Date.now(),
      data: { disposition },
    });

    // Check if this is a terminal disposition (no retry)
    const terminalDispositions: CallDisposition[] = [
      'confirmed', 'rescheduled', 'cancelled', 'wrong_number',
    ];

    if (terminalDispositions.includes(disposition)) {
      // Mark as completed
      await CallQueueItem.updateOne(
        { queueItemId },
        {
          $set: {
            status: 'completed',
            disposition,
            callId,
            lastError: error,
          },
          $push: { attemptHistory: attemptRecord },
        }
      );

      await removeFromAllQueues(queueItemId);

      logger.info({
        queueItemId,
        disposition,
        attemptCount: item.attemptCount,
      }, 'Call completed with terminal disposition');

      return { item: await CallQueueItem.findOne({ queueItemId }), shouldRetry: false };
    }

    // Check retry eligibility
    const shouldRetry = item.attemptCount < item.maxAttempts;

    if (!shouldRetry) {
      // Exhausted all retries
      await CallQueueItem.updateOne(
        { queueItemId },
        {
          $set: {
            status: 'exhausted',
            disposition,
            callId,
            lastError: error,
          },
          $push: { attemptHistory: attemptRecord },
        }
      );

      await removeFromAllQueues(queueItemId);

      logger.info({
        queueItemId,
        disposition,
        attemptCount: item.attemptCount,
        maxAttempts: item.maxAttempts,
      }, 'Call exhausted all retries');

      return { item: await CallQueueItem.findOne({ queueItemId }), shouldRetry: false };
    }

    // Will retry - the RetryEngine will set the actual time
    await CallQueueItem.updateOne(
      { queueItemId },
      {
        $set: {
          status: 'retry_pending',
          disposition,
          callId,
          lastError: error,
        },
        $push: { attemptHistory: attemptRecord },
      }
    );

    logger.info({
      queueItemId,
      disposition,
      attemptCount: item.attemptCount,
    }, 'Call marked for retry');

    return {
      item: await CallQueueItem.findOne({ queueItemId }),
      shouldRetry: true,
    };
  }

  /**
   * Schedule a retry for a queue item
   */
  async scheduleRetry(queueItemId: string, nextRetryAt: Date): Promise<ICallQueueItem | null> {
    await addToRetryQueue(queueItemId, nextRetryAt);

    const item = await CallQueueItem.findOneAndUpdate(
      { queueItemId },
      {
        $set: {
          status: 'retry_pending',
          nextRetryAt,
        },
      },
      { new: true }
    );

    if (item) {
      logger.info({
        queueItemId,
        nextRetryAt,
        attemptCount: item.attemptCount,
      }, 'Retry scheduled');
    }

    return item;
  }

  /**
   * Mark item as exhausted (no more retries, needs human intervention)
   */
  async markExhausted(queueItemId: string, reason: string): Promise<ICallQueueItem | null> {
    await removeFromAllQueues(queueItemId);

    const item = await CallQueueItem.findOneAndUpdate(
      { queueItemId },
      {
        $set: {
          status: 'exhausted',
          lastError: reason,
        },
      },
      { new: true }
    );

    if (item) {
      logger.info({
        queueItemId,
        reason,
        attemptCount: item.attemptCount,
      }, 'Queue item marked as exhausted');
    }

    return item;
  }

  /**
   * Cancel a queued call
   */
  async cancelQueueItem(queueItemId: string, reason?: string): Promise<ICallQueueItem | null> {
    await removeFromAllQueues(queueItemId);

    const item = await CallQueueItem.findOneAndUpdate(
      { queueItemId, status: { $nin: ['completed', 'in_progress'] } },
      {
        $set: {
          status: 'completed',
          disposition: 'cancelled',
          lastError: reason || 'Manually cancelled',
        },
      },
      { new: true }
    );

    if (item) {
      logger.info({
        queueItemId,
        reason,
      }, 'Queue item cancelled');
    }

    return item;
  }

  /**
   * Get queue item by ID
   */
  async getQueueItem(queueItemId: string): Promise<ICallQueueItem | null> {
    return CallQueueItem.findOne({ queueItemId });
  }

  /**
   * Get queue items for a patient
   */
  async getQueueItemsForPatient(
    patientId: string,
    options?: { status?: CallQueueStatus[]; limit?: number }
  ): Promise<ICallQueueItem[]> {
    const query: Record<string, unknown> = { patientId };
    if (options?.status) {
      query.status = { $in: options.status };
    }

    return CallQueueItem
      .find(query)
      .sort({ createdAt: -1 })
      .limit(options?.limit ?? 10);
  }

  /**
   * Get queue items for a campaign
   */
  async getQueueItemsForCampaign(
    campaignId: string,
    options?: { status?: CallQueueStatus[]; limit?: number; skip?: number }
  ): Promise<ICallQueueItem[]> {
    const query: Record<string, unknown> = { campaignId };
    if (options?.status) {
      query.status = { $in: options.status };
    }

    return CallQueueItem
      .find(query)
      .sort({ priority: -1, createdAt: 1 })
      .skip(options?.skip ?? 0)
      .limit(options?.limit ?? 100);
  }

  /**
   * Get comprehensive queue statistics
   */
  async getQueueStats(): Promise<QueueStats> {
    const config = getConfig();

    // Get Redis stats for real-time counts
    const redisStats = await getRedisQueueStats();

    // Get MongoDB stats for completed/failed/exhausted
    const [completedCount, failedCount, exhaustedCount] = await Promise.all([
      CallQueueItem.countDocuments({ status: 'completed' }),
      CallQueueItem.countDocuments({ status: 'failed' }),
      CallQueueItem.countDocuments({ status: 'exhausted' }),
    ]);

    // Get today's totals
    const todayTotal = await getTotalDailyCalls();
    const todayRemaining = Math.max(0, config.retryLimits.maxTotalDailyCalls - todayTotal);

    return {
      pending: redisStats.pendingCount,
      retry: redisStats.retryCount,
      inProgress: redisStats.inProgressCount,
      completed: completedCount,
      failed: failedCount,
      exhausted: exhaustedCount,
      todayTotal,
      todayRemaining,
    };
  }

  /**
   * Get items that need human escalation
   */
  async getItemsNeedingEscalation(limit: number = 50): Promise<ICallQueueItem[]> {
    return CallQueueItem
      .find({
        status: 'exhausted',
        // Exclude items that have already been escalated (would have metadata flag)
        'metadata.escalated': { $ne: true },
      })
      .sort({ createdAt: 1 })
      .limit(limit);
  }

  /**
   * Mark item as escalated
   */
  async markEscalated(queueItemId: string, escalationId: string): Promise<void> {
    await CallQueueItem.updateOne(
      { queueItemId },
      {
        $set: {
          'metadata.escalated': true,
          'metadata.escalationId': escalationId,
          'metadata.escalatedAt': new Date(),
        },
      }
    );
  }
}

// Singleton instance
let queueService: CallQueueService | null = null;

export function getCallQueueService(): CallQueueService {
  if (!queueService) {
    queueService = new CallQueueService();
  }
  return queueService;
}

export { CallQueueService };

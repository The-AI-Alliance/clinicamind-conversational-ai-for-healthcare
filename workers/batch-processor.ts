#!/usr/bin/env tsx
/**
 * Batch Processor Worker
 *
 * Orchestrates outbound call batches by:
 * - Pulling calls from the queue
 * - Managing concurrent call limits
 * - Coordinating with LiveKit for call initiation
 * - Handling call completion and retry logic
 *
 * Usage:
 *   pnpm batch:start         # Start batch processing
 *   pnpm batch:start:dev     # Development mode with auto-reload
 */

import 'dotenv/config';
import { randomUUID } from 'crypto';
import { RoomServiceClient } from 'livekit-server-sdk';
import { loadConfig, getConfig } from '../src/config/config.js';
import { createChildLogger } from '../src/observability/logger.js';
import { connectMongoDB } from '../src/db/mongoose.js';
import { getRedisClient, publishCallStatus } from '../src/state/redis.client.js';
import { getCallQueueService } from '../src/queue/call-queue.service.js';
import { getRetryEngine } from '../src/retry/retry-engine.js';
import { getRateLimiter } from '../src/resilience/rate-limiter.js';
import { createSipParticipant } from '../src/livekit/sip-bridge.js';
import { ICallQueueItem } from '../src/db/models/call-queue.model.js';
import { CallDisposition } from '../src/db/models/call.model.js';
import { loadConversationPreferences } from '../src/agent/adaptive-settings.js';

// Load configuration
loadConfig();
const config = getConfig();

const logger = createChildLogger({ module: 'batch-processor' });

/**
 * Active call tracking
 */
interface ActiveCall {
  queueItemId: string;
  callId: string;
  roomName: string;
  startedAt: Date;
  patientPhone: string;
}

/**
 * Batch Processor State
 */
interface BatchProcessorState {
  isRunning: boolean;
  isPaused: boolean;
  workerId: string;
  activeCalls: Map<string, ActiveCall>;
  batchCount: number;
  callsProcessed: number;
  callsSucceeded: number;
  callsFailed: number;
  startedAt: Date | null;
}

/**
 * Batch Processor Class
 */
class BatchProcessor {
  private state: BatchProcessorState;
  private batchInterval: ReturnType<typeof setInterval> | null = null;
  private roomServiceClient: RoomServiceClient;
  private queueService = getCallQueueService();
  private retryEngine = getRetryEngine();
  private rateLimiter = getRateLimiter();

  constructor() {
    this.state = {
      isRunning: false,
      isPaused: false,
      workerId: `batch-${randomUUID().slice(0, 8)}`,
      activeCalls: new Map(),
      batchCount: 0,
      callsProcessed: 0,
      callsSucceeded: 0,
      callsFailed: 0,
      startedAt: null,
    };

    // Initialize LiveKit room service client
    this.roomServiceClient = new RoomServiceClient(
      config.livekit.url.replace('ws://', 'http://').replace('wss://', 'https://'),
      config.livekit.apiKey,
      config.livekit.apiSecret
    );

    // Handle shutdown signals
    process.on('SIGINT', () => this.stop('SIGINT'));
    process.on('SIGTERM', () => this.stop('SIGTERM'));
  }

  /**
   * Start the batch processor
   */
  async start(): Promise<void> {
    if (this.state.isRunning) {
      logger.warn('Batch processor already running');
      return;
    }

    logger.info({
      workerId: this.state.workerId,
      batchSize: config.batch.batchSize,
      maxConcurrent: config.batch.maxConcurrentCalls,
      intervalMs: config.batch.batchIntervalMs,
      callWindow: `${config.callWindow.start} - ${config.callWindow.end} ${config.callWindow.timezone}`,
    }, 'Starting batch processor');

    // Initialize connections
    await this.initializeConnections();

    this.state.isRunning = true;
    this.state.startedAt = new Date();

    // Start batch processing interval
    this.batchInterval = setInterval(
      () => this.processBatch(),
      config.batch.batchIntervalMs
    );

    // Process first batch immediately
    await this.processBatch();

    logger.info({ workerId: this.state.workerId }, 'Batch processor started');
  }

  /**
   * Stop the batch processor
   */
  async stop(signal?: string): Promise<void> {
    if (!this.state.isRunning) {
      return;
    }

    logger.info({ signal, workerId: this.state.workerId }, 'Stopping batch processor');

    this.state.isRunning = false;

    // Clear batch interval
    if (this.batchInterval) {
      clearInterval(this.batchInterval);
      this.batchInterval = null;
    }

    // Wait for active calls to complete (with timeout)
    if (this.state.activeCalls.size > 0) {
      logger.info({
        activeCalls: this.state.activeCalls.size,
      }, 'Waiting for active calls to complete');

      // Wait up to 5 minutes for calls to complete
      const timeout = 5 * 60 * 1000;
      const startWait = Date.now();

      while (this.state.activeCalls.size > 0 && Date.now() - startWait < timeout) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        logger.debug({
          activeCalls: this.state.activeCalls.size,
          waitingMs: Date.now() - startWait,
        }, 'Still waiting for active calls');
      }

      if (this.state.activeCalls.size > 0) {
        logger.warn({
          remainingCalls: this.state.activeCalls.size,
        }, 'Timeout waiting for calls - forcing shutdown');
      }
    }

    // Log final stats
    logger.info({
      workerId: this.state.workerId,
      batchCount: this.state.batchCount,
      callsProcessed: this.state.callsProcessed,
      callsSucceeded: this.state.callsSucceeded,
      callsFailed: this.state.callsFailed,
      uptime: this.state.startedAt ? Date.now() - this.state.startedAt.getTime() : 0,
    }, 'Batch processor stopped');

    process.exit(0);
  }

  /**
   * Pause batch processing (keeps current calls running)
   */
  pause(): void {
    this.state.isPaused = true;
    logger.info({ workerId: this.state.workerId }, 'Batch processor paused');
  }

  /**
   * Resume batch processing
   */
  resume(): void {
    this.state.isPaused = false;
    logger.info({ workerId: this.state.workerId }, 'Batch processor resumed');
  }

  /**
   * Process a batch of calls
   */
  async processBatch(): Promise<void> {
    if (this.state.isPaused) {
      logger.debug('Batch processing paused - skipping');
      return;
    }

    // Check if within call window
    if (!this.isWithinCallWindow()) {
      logger.debug('Outside call window - skipping batch');
      return;
    }

    // Calculate available slots
    const availableSlots = config.batch.maxConcurrentCalls - this.state.activeCalls.size;
    if (availableSlots <= 0) {
      logger.debug({
        activeCalls: this.state.activeCalls.size,
        maxConcurrent: config.batch.maxConcurrentCalls,
      }, 'No available slots - skipping batch');
      return;
    }

    // Get batch of calls to process
    const batchSize = Math.min(availableSlots, config.batch.batchSize);
    const items = await this.queueService.dequeueNextBatch(batchSize);

    if (items.length === 0) {
      logger.debug('No calls ready to process');
      return;
    }

    this.state.batchCount++;
    logger.info({
      batchNumber: this.state.batchCount,
      itemCount: items.length,
      activeCalls: this.state.activeCalls.size,
    }, 'Processing batch');

    // Process items concurrently
    const results = await Promise.allSettled(
      items.map(item => this.initiateCall(item))
    );

    // Log batch results
    const succeeded = results.filter(r => r.status === 'fulfilled').length;
    const failed = results.filter(r => r.status === 'rejected').length;

    logger.info({
      batchNumber: this.state.batchCount,
      succeeded,
      failed,
    }, 'Batch processed');
  }

  /**
   * Initiate an outbound call for a queue item
   */
  async initiateCall(item: ICallQueueItem): Promise<void> {
    const callId = `outbound-${item.queueItemId}-${Date.now()}`;
    const roomName = `outbound-${item.patientPhone.replace(/[^\d]/g, '')}-${Date.now()}`;

    try {
      // Check rate limits for LiveKit and Twilio
      const livekitCheck = await this.rateLimiter.checkLimit('livekit');
      const twilioCheck = await this.rateLimiter.checkLimit('twilio');

      if (!livekitCheck.allowed || !twilioCheck.allowed) {
        logger.warn({
          queueItemId: item.queueItemId,
          livekitAllowed: livekitCheck.allowed,
          twilioAllowed: twilioCheck.allowed,
        }, 'Rate limited - deferring call');

        // Schedule retry in 1 minute
        const nextRetryAt = new Date(Date.now() + 60000);
        await this.queueService.scheduleRetry(item.queueItemId, nextRetryAt);
        return;
      }

      // Mark as in progress
      await this.queueService.markInProgress(item.queueItemId, callId);

      // Track active call
      const activeCall: ActiveCall = {
        queueItemId: item.queueItemId,
        callId,
        roomName,
        startedAt: new Date(),
        patientPhone: item.patientPhone,
      };
      this.state.activeCalls.set(item.queueItemId, activeCall);

      // Pre-load conversation preferences for returning callers (Phase 2)
      // For outbound calls we know the phone + patient upfront, so embed in room metadata
      const adaptiveSettings = await loadConversationPreferences(
        item.patientPhone,
        item.patientId
      );

      if (adaptiveSettings.source === 'learned') {
        logger.info({
          queueItemId: item.queueItemId,
          patientPhone: item.patientPhone,
          confidence: adaptiveSettings.confidenceLevel,
          initialTTSSpeed: adaptiveSettings.initialTTSSpeed,
          avgWPM: adaptiveSettings.preferences?.avgWPM,
        }, 'Pre-loaded conversation preferences for outbound call');
      }

      // Create LiveKit room with preferences in metadata
      await this.roomServiceClient.createRoom({
        name: roomName,
        emptyTimeout: 300, // 5 minutes timeout if empty
        maxParticipants: 3, // Agent + Patient + possible observer
        metadata: JSON.stringify({
          callId,
          queueItemId: item.queueItemId,
          patientId: item.patientId,
          patientName: item.patientName,
          appointmentId: item.appointmentId,
          direction: 'outbound',
          conversationPreferences: adaptiveSettings.preferences || null,
          adaptiveSettings: {
            initialTTSSpeed: adaptiveSettings.initialTTSSpeed,
            conservativeTurnDetection: adaptiveSettings.conservativeTurnDetection,
            confidenceLevel: adaptiveSettings.confidenceLevel,
            source: adaptiveSettings.source,
          },
        }),
      });

      logger.info({
        queueItemId: item.queueItemId,
        callId,
        roomName,
        patientPhone: item.patientPhone,
      }, 'Room created for outbound call');

      // Verify outbound trunk is configured
      const outboundTrunkId = config.livekit.sip.outboundTrunkId;
      if (!outboundTrunkId) {
        throw new Error('SIP outbound trunk not configured (SIP_OUTBOUND_TRUNK_ID)');
      }

      // Create SIP participant (initiates outbound call)
      const sipResult = await createSipParticipant({
        roomName,
        sipTrunkId: outboundTrunkId,
        sipCallTo: `sip:${item.patientPhone}@${config.twilio.sipDomain || 'pstn.twilio.com'}`,
        sipNumber: config.livekit.sip.outboundNumber || config.twilio.phoneNumber,
        participantIdentity: `patient-${item.patientId}`,
        participantName: item.patientName,
        playDialtone: true,
        krispEnabled: true,
      });

      logger.info({
        queueItemId: item.queueItemId,
        callId,
        sipCallId: sipResult.sipCallId,
        participantId: sipResult.participantId,
      }, 'SIP participant created - call dialing');

      // Publish ringing event
      await publishCallStatus({
        callId,
        queueItemId: item.queueItemId,
        event: 'ringing',
        timestamp: Date.now(),
        data: {
          roomName,
          sipCallId: sipResult.sipCallId,
          patientPhone: item.patientPhone,
        },
      });

      // Set up room event monitoring for call completion
      // Note: In production, this would be handled by webhooks or room service events
      // For now, we set a timeout to check call status
      this.monitorCall(activeCall);

      this.state.callsProcessed++;

    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({
        queueItemId: item.queueItemId,
        callId,
        error: message,
      }, 'Failed to initiate call');

      // Handle call failure
      await this.handleCallComplete(
        item.queueItemId,
        'agent_error',
        callId,
        undefined,
        message
      );

      this.state.callsFailed++;
    }
  }

  /**
   * Monitor an active call for completion
   */
  private monitorCall(activeCall: ActiveCall): void {
    // Check room status periodically
    const checkInterval = setInterval(async () => {
      try {
        // Get room info
        const rooms = await this.roomServiceClient.listRooms([activeCall.roomName]);

        if (rooms.length === 0) {
          // Room no longer exists - call ended
          clearInterval(checkInterval);

          // Determine disposition based on duration
          const duration = (Date.now() - activeCall.startedAt.getTime()) / 1000;
          let disposition: CallDisposition = 'no_answer';

          if (duration < 15) {
            // Very short - likely no answer or busy
            disposition = 'no_answer';
          } else if (duration < 30) {
            // Short - might have been answered but hung up quickly
            disposition = 'patient_hangup';
          } else {
            // Longer call - likely completed
            disposition = 'confirmed';
          }

          await this.handleCallComplete(
            activeCall.queueItemId,
            disposition,
            activeCall.callId,
            Math.floor(duration)
          );
          return;
        }

        const room = rooms[0];
        if (!room) {
          return;
        }

        // Check participant count
        const participantCount = room.numParticipants;

        if (participantCount === 0) {
          // No participants - call ended
          clearInterval(checkInterval);

          const duration = (Date.now() - activeCall.startedAt.getTime()) / 1000;
          await this.handleCallComplete(
            activeCall.queueItemId,
            'confirmed',
            activeCall.callId,
            Math.floor(duration)
          );
        }

        // Check for call timeout (max 10 minutes per call)
        const elapsed = Date.now() - activeCall.startedAt.getTime();
        if (elapsed > 10 * 60 * 1000) {
          clearInterval(checkInterval);
          logger.warn({
            queueItemId: activeCall.queueItemId,
            callId: activeCall.callId,
          }, 'Call timeout - force ending');

          // End the room
          await this.roomServiceClient.deleteRoom(activeCall.roomName);

          await this.handleCallComplete(
            activeCall.queueItemId,
            'disconnected',
            activeCall.callId,
            Math.floor(elapsed / 1000)
          );
        }

      } catch (error) {
        // Log but don't stop monitoring
        logger.debug({
          queueItemId: activeCall.queueItemId,
          error: error instanceof Error ? error.message : String(error),
        }, 'Error monitoring call');
      }
    }, 5000); // Check every 5 seconds

    // Also set a maximum timeout
    setTimeout(() => {
      clearInterval(checkInterval);
    }, 15 * 60 * 1000); // Stop monitoring after 15 minutes
  }

  /**
   * Handle call completion
   */
  async handleCallComplete(
    queueItemId: string,
    disposition: CallDisposition,
    callId?: string,
    durationSeconds?: number,
    error?: string
  ): Promise<void> {
    logger.info({
      queueItemId,
      callId,
      disposition,
      durationSeconds,
    }, 'Call completed');

    // Remove from active calls
    this.state.activeCalls.delete(queueItemId);

    // Update queue item
    const result = await this.queueService.completeCall(
      queueItemId,
      disposition,
      callId,
      durationSeconds,
      error
    );

    // Handle retry if needed
    if (result.shouldRetry && result.item) {
      const retryResult = await this.retryEngine.scheduleRetry(result.item, disposition);
      logger.info({
        queueItemId,
        disposition,
        shouldRetry: retryResult.shouldRetry,
        nextRetryAt: retryResult.nextRetryAt,
        reason: retryResult.reason,
      }, 'Retry decision made');
    }

    // Update stats
    if (disposition === 'confirmed' || disposition === 'rescheduled') {
      this.state.callsSucceeded++;
    } else if (!result.shouldRetry) {
      this.state.callsFailed++;
    }
  }

  /**
   * Check if current time is within the configured call window
   */
  private isWithinCallWindow(): boolean {
    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();

    // Parse window times with defaults
    const startParts = config.callWindow.start.split(':').map(Number);
    const endParts = config.callWindow.end.split(':').map(Number);
    const startHour = startParts[0] ?? 9;
    const startMin = startParts[1] ?? 0;
    const endHour = endParts[0] ?? 20;
    const endMin = endParts[1] ?? 0;

    const currentMinutes = hours * 60 + minutes;
    const startMinutes = startHour * 60 + startMin;
    const endMinutes = endHour * 60 + endMin;

    // Check weekend (optionally allow via config)
    const dayOfWeek = now.getDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      // Could add weekend support through config
      return false;
    }

    return currentMinutes >= startMinutes && currentMinutes <= endMinutes;
  }

  /**
   * Initialize database and Redis connections
   */
  private async initializeConnections(): Promise<void> {
    // Connect to MongoDB
    await connectMongoDB(config.mongodb.url);
    logger.info('Connected to MongoDB');

    // Initialize Redis
    getRedisClient();
    logger.info('Connected to Redis');
  }

  /**
   * Get current processor stats
   */
  getStats(): {
    isRunning: boolean;
    isPaused: boolean;
    workerId: string;
    activeCalls: number;
    batchCount: number;
    callsProcessed: number;
    callsSucceeded: number;
    callsFailed: number;
    uptime: number;
  } {
    return {
      isRunning: this.state.isRunning,
      isPaused: this.state.isPaused,
      workerId: this.state.workerId,
      activeCalls: this.state.activeCalls.size,
      batchCount: this.state.batchCount,
      callsProcessed: this.state.callsProcessed,
      callsSucceeded: this.state.callsSucceeded,
      callsFailed: this.state.callsFailed,
      uptime: this.state.startedAt ? Date.now() - this.state.startedAt.getTime() : 0,
    };
  }
}

// Create and export singleton instance
const batchProcessor = new BatchProcessor();

// Start the processor
batchProcessor.start().catch((error) => {
  logger.error({ error }, 'Failed to start batch processor');
  process.exit(1);
});

export { BatchProcessor, batchProcessor };

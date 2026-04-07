/**
 * Retry Engine
 *
 * Handles retry logic for failed calls, including:
 * - Disposition-based retry rules
 * - Call window enforcement
 * - Progressive delay calculation
 * - Daily limit checking
 */

import { createChildLogger } from '../observability/logger.js';
import { getConfig } from '../config/config.js';
import { CallDisposition } from '../db/models/call.model.js';
import {
  RetryPolicy,
  IRetryPolicy,
  IRetryRule,
  DEFAULT_RETRY_RULES,
  HumanEscalation,
  EscalationReason,
} from '../db/models/retry-policy.model.js';
import { ICallQueueItem } from '../db/models/call-queue.model.js';
import { getCallQueueService } from '../queue/call-queue.service.js';
import { getDailyAttempts } from '../state/redis.client.js';
import { randomUUID } from 'crypto';

const logger = createChildLogger({ module: 'retry-engine' });

/**
 * Retry decision result
 */
export interface RetryDecision {
  shouldRetry: boolean;
  nextRetryAt?: Date;
  reason: string;
  escalate?: boolean;
  escalationReason?: EscalationReason;
}

/**
 * Retry Engine - handles retry logic
 */
class RetryEngine {
  private config = getConfig();
  private defaultPolicy: IRetryPolicy | null = null;

  /**
   * Determine if a call should be retried and when
   */
  async shouldRetry(
    queueItem: ICallQueueItem,
    disposition: CallDisposition
  ): Promise<RetryDecision> {
    // Get retry policy
    const policy = await this.getRetryPolicy(queueItem.retryPolicyId);

    // Find rule for this disposition
    const rule = this.findRule(policy, disposition);

    // Check if disposition allows retry
    if (rule.skipRetry) {
      return {
        shouldRetry: false,
        reason: `Disposition '${disposition}' does not allow retry`,
        escalate: disposition === 'wrong_number',
        escalationReason: disposition === 'wrong_number' ? 'wrong_number' : undefined,
      };
    }

    // Check attempt count against rule max
    if (queueItem.attemptCount >= rule.maxRetries) {
      return {
        shouldRetry: false,
        reason: `Max retries (${rule.maxRetries}) reached for disposition '${disposition}'`,
        escalate: true,
        escalationReason: 'retries_exhausted',
      };
    }

    // Check against queue item's own max attempts
    if (queueItem.attemptCount >= queueItem.maxAttempts) {
      return {
        shouldRetry: false,
        reason: `Max attempts (${queueItem.maxAttempts}) reached`,
        escalate: true,
        escalationReason: 'retries_exhausted',
      };
    }

    // Check daily patient attempts
    const dailyAttempts = await getDailyAttempts(queueItem.patientId);
    if (dailyAttempts >= policy.maxDailyAttemptsPerPatient) {
      return {
        shouldRetry: false,
        reason: `Daily attempt limit (${policy.maxDailyAttemptsPerPatient}) reached for patient`,
        escalate: false, // Will retry tomorrow
      };
    }

    // Calculate next retry time
    const delayIndex = Math.min(queueItem.attemptCount - 1, rule.retryDelayMinutes.length - 1);
    const delayMinutes = rule.retryDelayMinutes[delayIndex] || rule.retryDelayMinutes[rule.retryDelayMinutes.length - 1] || 30;

    let nextRetryAt = new Date(Date.now() + delayMinutes * 60 * 1000);

    // Adjust for call window
    nextRetryAt = this.adjustForCallWindow(nextRetryAt, policy);

    // Check notAfter constraint
    if (queueItem.notAfter && nextRetryAt > queueItem.notAfter) {
      return {
        shouldRetry: false,
        reason: 'Next retry would exceed call window deadline (notAfter)',
        escalate: true,
        escalationReason: 'retries_exhausted',
      };
    }

    return {
      shouldRetry: true,
      nextRetryAt,
      reason: `Retry ${queueItem.attemptCount + 1}/${rule.maxRetries} scheduled in ${delayMinutes} minutes`,
    };
  }

  /**
   * Schedule a retry for a queue item
   */
  async scheduleRetry(
    queueItem: ICallQueueItem,
    disposition: CallDisposition
  ): Promise<RetryDecision> {
    const decision = await this.shouldRetry(queueItem, disposition);

    if (decision.shouldRetry && decision.nextRetryAt) {
      const queueService = getCallQueueService();
      await queueService.scheduleRetry(queueItem.queueItemId, decision.nextRetryAt);

      logger.info({
        queueItemId: queueItem.queueItemId,
        disposition,
        nextRetryAt: decision.nextRetryAt,
        attemptCount: queueItem.attemptCount,
      }, 'Retry scheduled');
    } else if (decision.escalate) {
      // Create human escalation
      await this.createEscalation(queueItem, decision.escalationReason || 'retries_exhausted');

      logger.info({
        queueItemId: queueItem.queueItemId,
        disposition,
        escalationReason: decision.escalationReason,
      }, 'Escalation created');
    }

    return decision;
  }

  /**
   * Create human escalation for a queue item
   */
  async createEscalation(
    queueItem: ICallQueueItem,
    reason: EscalationReason
  ): Promise<void> {
    const escalationId = `esc_${randomUUID()}`;

    // Build attempt history for escalation
    const attemptHistory = queueItem.attemptHistory.map(a => ({
      attemptNumber: a.attemptNumber,
      disposition: a.disposition,
      timestamp: a.timestamp,
      error: a.error,
    }));

    // Create escalation record
    const escalation = new HumanEscalation({
      escalationId,
      queueItemId: queueItem.queueItemId,
      patientId: queueItem.patientId,
      patientPhone: queueItem.patientPhone,
      patientName: queueItem.patientName,
      appointmentId: queueItem.appointmentId,
      reason,
      priority: this.getEscalationPriority(reason),
      attemptHistory,
      status: 'pending',
      metadata: {
        lastDisposition: queueItem.disposition,
        totalAttempts: queueItem.attemptCount,
        providerName: queueItem.providerName,
        appointmentDate: queueItem.appointmentDate,
        appointmentTime: queueItem.appointmentTime,
      },
    });

    await escalation.save();

    // Mark queue item as escalated
    const queueService = getCallQueueService();
    await queueService.markEscalated(queueItem.queueItemId, escalationId);

    logger.info({
      escalationId,
      queueItemId: queueItem.queueItemId,
      reason,
      patientId: queueItem.patientId,
    }, 'Human escalation created');
  }

  /**
   * Get retry policy (by ID or default)
   */
  async getRetryPolicy(policyId?: string): Promise<IRetryPolicy> {
    // Try to get specific policy
    if (policyId) {
      const policy = await RetryPolicy.findOne({ policyId, isActive: true });
      if (policy) {
        return policy;
      }
      logger.warn({ policyId }, 'Retry policy not found, using default');
    }

    // Get or create default policy
    if (!this.defaultPolicy) {
      this.defaultPolicy = await RetryPolicy.findOne({ isDefault: true, isActive: true });

      if (!this.defaultPolicy) {
        // Create default policy
        this.defaultPolicy = await this.createDefaultPolicy();
      }
    }

    return this.defaultPolicy;
  }

  /**
   * Create the default retry policy
   */
  async createDefaultPolicy(): Promise<IRetryPolicy> {
    const config = getConfig();

    const policy = new RetryPolicy({
      policyId: `policy_default`,
      name: 'Default Retry Policy',
      description: 'Automatically created default retry policy',
      isDefault: true,
      isActive: true,
      rules: DEFAULT_RETRY_RULES,
      callWindowStart: config.callWindow.start,
      callWindowEnd: config.callWindow.end,
      timezone: config.callWindow.timezone,
      maxDailyAttemptsPerPatient: config.retryLimits.maxDailyAttemptsPerPatient,
      maxDailyTotalCalls: config.retryLimits.maxTotalDailyCalls,
      allowWeekends: false,
      blockedDates: [],
    });

    await policy.save();
    logger.info({ policyId: policy.policyId }, 'Default retry policy created');

    return policy;
  }

  /**
   * Find the retry rule for a disposition
   */
  private findRule(policy: IRetryPolicy, disposition: CallDisposition): IRetryRule {
    const rule = policy.rules.find(r => r.disposition === disposition);

    if (rule) {
      return rule;
    }

    // Default rule for unknown dispositions
    return {
      disposition,
      maxRetries: 1,
      retryDelayMinutes: [30],
      skipRetry: false,
    };
  }

  /**
   * Adjust retry time to fit within call window
   */
  private adjustForCallWindow(time: Date, policy: IRetryPolicy): Date {
    const result = new Date(time);

    // Parse call window times with defaults
    const startParts = policy.callWindowStart.split(':').map(Number);
    const endParts = policy.callWindowEnd.split(':').map(Number);
    const startHour = startParts[0] ?? 9;
    const startMin = startParts[1] ?? 0;
    const endHour = endParts[0] ?? 20;
    const endMin = endParts[1] ?? 0;

    // Get hours and minutes in the target timezone
    // For simplicity, we'll work with local time here
    // In production, use a proper timezone library like luxon or date-fns-tz
    const hours = result.getHours();
    const minutes = result.getMinutes();
    const dayOfWeek = result.getDay(); // 0 = Sunday, 6 = Saturday

    // Check weekend restriction
    if (!policy.allowWeekends && (dayOfWeek === 0 || dayOfWeek === 6)) {
      // Move to Monday
      const daysUntilMonday = dayOfWeek === 0 ? 1 : 2;
      result.setDate(result.getDate() + daysUntilMonday);
      result.setHours(startHour, startMin, 0, 0);
      return result;
    }

    // Check if before window start
    if (hours < startHour || (hours === startHour && minutes < startMin)) {
      result.setHours(startHour, startMin, 0, 0);
      return result;
    }

    // Check if after window end
    if (hours > endHour || (hours === endHour && minutes > endMin)) {
      // Move to next day at window start
      result.setDate(result.getDate() + 1);
      result.setHours(startHour, startMin, 0, 0);

      // Check if next day is a weekend
      const nextDayOfWeek = result.getDay();
      if (!policy.allowWeekends && (nextDayOfWeek === 0 || nextDayOfWeek === 6)) {
        const daysUntilMonday = nextDayOfWeek === 0 ? 1 : 2;
        result.setDate(result.getDate() + daysUntilMonday);
      }

      return result;
    }

    // Check blocked dates
    const dateStr = result.toISOString().split('T')[0];
    if (dateStr && policy.blockedDates.includes(dateStr)) {
      // Move to next non-blocked day
      result.setDate(result.getDate() + 1);
      result.setHours(startHour, startMin, 0, 0);
      return this.adjustForCallWindow(result, policy); // Recursive check
    }

    return result;
  }

  /**
   * Get escalation priority based on reason
   */
  private getEscalationPriority(reason: EscalationReason): number {
    const priorities: Record<EscalationReason, number> = {
      complaint: 10,           // Highest - patient unhappy
      wrong_number: 8,         // High - need to fix data
      special_request: 7,      // High - patient waiting
      technical_issue: 6,      // Medium - might be fixable
      retries_exhausted: 5,    // Normal - standard escalation
    };
    return priorities[reason] ?? 5;
  }

  /**
   * Update retry policy rules
   */
  async updatePolicyRules(policyId: string, rules: IRetryRule[]): Promise<IRetryPolicy | null> {
    const policy = await RetryPolicy.findOneAndUpdate(
      { policyId },
      { $set: { rules } },
      { new: true }
    );

    if (policy) {
      // Clear cached default if this is it
      if (policy.isDefault) {
        this.defaultPolicy = policy;
      }
      logger.info({ policyId, ruleCount: rules.length }, 'Retry policy rules updated');
    }

    return policy;
  }

  /**
   * Get pending escalations
   */
  async getPendingEscalations(options?: {
    limit?: number;
    reason?: EscalationReason;
  }): Promise<typeof HumanEscalation.prototype[]> {
    const query: Record<string, unknown> = { status: 'pending' };
    if (options?.reason) {
      query.reason = options.reason;
    }

    return HumanEscalation
      .find(query)
      .sort({ priority: -1, createdAt: 1 })
      .limit(options?.limit ?? 50);
  }

  /**
   * Assign escalation to a staff member
   */
  async assignEscalation(
    escalationId: string,
    assignedTo: string
  ): Promise<typeof HumanEscalation.prototype | null> {
    return HumanEscalation.findOneAndUpdate(
      { escalationId, status: 'pending' },
      {
        $set: {
          status: 'assigned',
          assignedTo,
          assignedAt: new Date(),
        },
      },
      { new: true }
    );
  }

  /**
   * Complete an escalation
   */
  async completeEscalation(
    escalationId: string,
    notes: string,
    resolvedDisposition?: string
  ): Promise<typeof HumanEscalation.prototype | null> {
    return HumanEscalation.findOneAndUpdate(
      { escalationId, status: { $in: ['assigned', 'in_progress'] } },
      {
        $set: {
          status: 'completed',
          resolutionNotes: notes,
          resolvedDisposition,
          completedAt: new Date(),
        },
      },
      { new: true }
    );
  }
}

// Singleton instance
let retryEngine: RetryEngine | null = null;

export function getRetryEngine(): RetryEngine {
  if (!retryEngine) {
    retryEngine = new RetryEngine();
  }
  return retryEngine;
}

export { RetryEngine };

import mongoose, { Schema, Document, Model } from 'mongoose';
import { CallDisposition } from './call.model.js';

/**
 * Call Queue Item Status
 */
export type CallQueueStatus =
  | 'pending'        // Waiting to be processed
  | 'scheduled'      // Scheduled for a specific time
  | 'in_progress'    // Currently being dialed/in call
  | 'completed'      // Call finished successfully
  | 'failed'         // Call failed, may be retried
  | 'retry_pending'  // Waiting for retry
  | 'exhausted';     // All retries exhausted

/**
 * Call Queue Item Interface
 */
export interface ICallQueueItem extends Document {
  queueItemId: string;
  campaignId?: string;

  // Patient info
  patientId: string;
  patientPhone: string;
  patientName: string;
  appointmentId?: string;
  appointmentDate?: string;
  appointmentTime?: string;

  // Provider info
  providerId?: string;
  providerName?: string;

  // Queue status
  status: CallQueueStatus;
  priority: number;  // 1-10, higher = more urgent

  // Scheduling
  scheduledAt?: Date;
  notBefore?: Date;   // Don't call before this time
  notAfter?: Date;    // Don't call after this time

  // Retry tracking
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt?: Date;
  nextRetryAt?: Date;
  retryPolicyId?: string;

  // Results
  disposition?: CallDisposition;
  callId?: string;
  lastError?: string;

  // Attempt history
  attemptHistory: {
    attemptNumber: number;
    callId?: string;
    disposition?: CallDisposition;
    timestamp: Date;
    durationSeconds?: number;
    error?: string;
  }[];

  // Metadata
  metadata: Record<string, unknown>;

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Attempt history subdocument schema
 */
const AttemptHistorySchema = new Schema({
  attemptNumber: { type: Number, required: true },
  callId: { type: String },
  disposition: {
    type: String,
    enum: [
      'confirmed', 'rescheduled', 'cancelled', 'no_answer', 'failed', 'in_progress', 'voicemail',
      'busy', 'disconnected', 'patient_hangup', 'wrong_number', 'agent_error', 'provider_error'
    ],
  },
  timestamp: { type: Date, required: true },
  durationSeconds: { type: Number },
  error: { type: String },
}, { _id: false });

/**
 * Call Queue Item Schema
 */
const CallQueueItemSchema = new Schema<ICallQueueItem>({
  queueItemId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  campaignId: { type: String, sparse: true, index: true },

  // Patient info
  patientId: { type: String, required: true, index: true },
  patientPhone: { type: String, required: true, index: true },
  patientName: { type: String, required: true },
  appointmentId: { type: String, sparse: true },
  appointmentDate: { type: String },
  appointmentTime: { type: String },

  // Provider info
  providerId: { type: String, sparse: true },
  providerName: { type: String },

  // Queue status
  status: {
    type: String,
    enum: ['pending', 'scheduled', 'in_progress', 'completed', 'failed', 'retry_pending', 'exhausted'],
    default: 'pending',
    index: true,
  },
  priority: {
    type: Number,
    default: 5,
    min: 1,
    max: 10,
    index: true,
  },

  // Scheduling
  scheduledAt: { type: Date, index: true },
  notBefore: { type: Date },
  notAfter: { type: Date },

  // Retry tracking
  attemptCount: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 3 },
  lastAttemptAt: { type: Date },
  nextRetryAt: { type: Date, index: true },
  retryPolicyId: { type: String },

  // Results
  disposition: {
    type: String,
    enum: [
      'confirmed', 'rescheduled', 'cancelled', 'no_answer', 'failed', 'in_progress', 'voicemail',
      'busy', 'disconnected', 'patient_hangup', 'wrong_number', 'agent_error', 'provider_error'
    ],
  },
  callId: { type: String, sparse: true },
  lastError: { type: String },

  // Attempt history
  attemptHistory: { type: [AttemptHistorySchema], default: [] },

  // Metadata
  metadata: { type: Schema.Types.Mixed, default: {} },
}, {
  timestamps: true,
  collection: 'callQueueItems',
});

// Compound indexes for queue operations
CallQueueItemSchema.index({ status: 1, scheduledAt: 1 });
CallQueueItemSchema.index({ status: 1, nextRetryAt: 1 });
CallQueueItemSchema.index({ status: 1, priority: -1, createdAt: 1 });
CallQueueItemSchema.index({ patientId: 1, createdAt: -1 });
CallQueueItemSchema.index({ campaignId: 1, status: 1 });

export const CallQueueItem: Model<ICallQueueItem> = mongoose.model<ICallQueueItem>('CallQueueItem', CallQueueItemSchema);

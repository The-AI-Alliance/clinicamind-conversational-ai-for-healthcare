import mongoose, { Schema, Document, Model } from 'mongoose';
import { CallDisposition } from './call.model.js';

/**
 * Retry Rule - defines retry behavior for a specific disposition
 */
export interface IRetryRule {
  disposition: CallDisposition;
  maxRetries: number;
  retryDelayMinutes: number[];  // Progressive delays [5, 15, 30, 60]
  skipRetry?: boolean;          // If true, never retry this disposition
}

/**
 * Retry Policy Interface
 */
export interface IRetryPolicy extends Document {
  policyId: string;
  name: string;
  description?: string;
  isDefault: boolean;
  isActive: boolean;

  // Retry rules per disposition
  rules: IRetryRule[];

  // Time-of-day restrictions
  callWindowStart: string;  // "09:00" (24-hour format)
  callWindowEnd: string;    // "20:00"
  timezone: string;         // "America/New_York"

  // Daily limits
  maxDailyAttemptsPerPatient: number;
  maxDailyTotalCalls: number;

  // Weekend/holiday settings
  allowWeekends: boolean;
  blockedDates: string[];  // ISO dates to skip

  // Metadata
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Retry Rule Schema
 */
const RetryRuleSchema = new Schema<IRetryRule>({
  disposition: {
    type: String,
    required: true,
    enum: [
      'confirmed', 'rescheduled', 'cancelled', 'no_answer', 'failed', 'in_progress', 'voicemail',
      'busy', 'disconnected', 'patient_hangup', 'wrong_number', 'agent_error', 'provider_error'
    ],
  },
  maxRetries: { type: Number, required: true, default: 3 },
  retryDelayMinutes: { type: [Number], required: true, default: [30, 120, 1440] },
  skipRetry: { type: Boolean, default: false },
}, { _id: false });

/**
 * Retry Policy Schema
 */
const RetryPolicySchema = new Schema<IRetryPolicy>({
  policyId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  name: { type: String, required: true },
  description: { type: String },
  isDefault: { type: Boolean, default: false, index: true },
  isActive: { type: Boolean, default: true, index: true },

  // Retry rules
  rules: { type: [RetryRuleSchema], default: [] },

  // Time-of-day restrictions
  callWindowStart: { type: String, default: '09:00' },
  callWindowEnd: { type: String, default: '20:00' },
  timezone: { type: String, default: 'America/New_York' },

  // Daily limits
  maxDailyAttemptsPerPatient: { type: Number, default: 3 },
  maxDailyTotalCalls: { type: Number, default: 500 },

  // Weekend/holiday settings
  allowWeekends: { type: Boolean, default: false },
  blockedDates: { type: [String], default: [] },
}, {
  timestamps: true,
  collection: 'retryPolicies',
});

export const RetryPolicy: Model<IRetryPolicy> = mongoose.model<IRetryPolicy>('RetryPolicy', RetryPolicySchema);

/**
 * Default retry rules - used when creating default policy
 */
export const DEFAULT_RETRY_RULES: IRetryRule[] = [
  // No answer - most common, retry a few times
  {
    disposition: 'no_answer',
    maxRetries: 3,
    retryDelayMinutes: [30, 120, 1440],  // 30min, 2hr, next day
    skipRetry: false,
  },
  // Busy - quick retries
  {
    disposition: 'busy',
    maxRetries: 5,
    retryDelayMinutes: [5, 15, 30, 60, 120],  // 5min, 15min, 30min, 1hr, 2hr
    skipRetry: false,
  },
  // Voicemail - fewer retries, longer delays
  {
    disposition: 'voicemail',
    maxRetries: 2,
    retryDelayMinutes: [240, 1440],  // 4hr, next day
    skipRetry: false,
  },
  // Disconnected - quick retry for dropped calls
  {
    disposition: 'disconnected',
    maxRetries: 2,
    retryDelayMinutes: [5, 30],  // 5min, 30min
    skipRetry: false,
  },
  // Patient hung up early - one more try
  {
    disposition: 'patient_hangup',
    maxRetries: 1,
    retryDelayMinutes: [120],  // 2hr
    skipRetry: false,
  },
  // Wrong number - no retry
  {
    disposition: 'wrong_number',
    maxRetries: 0,
    retryDelayMinutes: [],
    skipRetry: true,
  },
  // Agent error - retry for technical issues
  {
    disposition: 'agent_error',
    maxRetries: 3,
    retryDelayMinutes: [1, 5, 15],  // 1min, 5min, 15min
    skipRetry: false,
  },
  // Provider error - retry for service failures
  {
    disposition: 'provider_error',
    maxRetries: 2,
    retryDelayMinutes: [5, 30],  // 5min, 30min
    skipRetry: false,
  },
  // Success dispositions - no retry
  {
    disposition: 'confirmed',
    maxRetries: 0,
    retryDelayMinutes: [],
    skipRetry: true,
  },
  {
    disposition: 'rescheduled',
    maxRetries: 0,
    retryDelayMinutes: [],
    skipRetry: true,
  },
  {
    disposition: 'cancelled',
    maxRetries: 0,
    retryDelayMinutes: [],
    skipRetry: true,
  },
  // Failed - general failure, one retry
  {
    disposition: 'failed',
    maxRetries: 1,
    retryDelayMinutes: [30],
    skipRetry: false,
  },
];

// ============================================================================
// Human Escalation Model
// ============================================================================

/**
 * Escalation Reason
 */
export type EscalationReason =
  | 'retries_exhausted'   // All retry attempts failed
  | 'wrong_number'        // Patient marked as wrong number
  | 'special_request'     // Patient requested human callback
  | 'technical_issue'     // Persistent technical problems
  | 'complaint';          // Patient expressed complaint

/**
 * Escalation Status
 */
export type EscalationStatus =
  | 'pending'     // Awaiting assignment
  | 'assigned'    // Assigned to staff member
  | 'in_progress' // Being handled
  | 'completed'   // Successfully resolved
  | 'skipped';    // Marked as not needed

/**
 * Human Escalation Interface
 */
export interface IHumanEscalation extends Document {
  escalationId: string;
  queueItemId: string;

  // Patient info
  patientId: string;
  patientPhone: string;
  patientName: string;
  appointmentId?: string;

  // Escalation details
  reason: EscalationReason;
  priority: number;  // 1-10, higher = more urgent

  // Attempt history
  attemptHistory: {
    attemptNumber: number;
    disposition?: string;
    timestamp: Date;
    error?: string;
  }[];

  // Assignment
  status: EscalationStatus;
  assignedTo?: string;      // Staff user ID
  assignedAt?: Date;

  // Resolution
  resolutionNotes?: string;
  resolvedDisposition?: string;
  completedAt?: Date;

  // Metadata
  metadata: Record<string, unknown>;

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Escalation Attempt History Schema
 */
const EscalationAttemptSchema = new Schema({
  attemptNumber: { type: Number, required: true },
  disposition: { type: String },
  timestamp: { type: Date, required: true },
  error: { type: String },
}, { _id: false });

/**
 * Human Escalation Schema
 */
const HumanEscalationSchema = new Schema<IHumanEscalation>({
  escalationId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  queueItemId: { type: String, required: true, index: true },

  // Patient info
  patientId: { type: String, required: true, index: true },
  patientPhone: { type: String, required: true },
  patientName: { type: String, required: true },
  appointmentId: { type: String, sparse: true },

  // Escalation details
  reason: {
    type: String,
    required: true,
    enum: ['retries_exhausted', 'wrong_number', 'special_request', 'technical_issue', 'complaint'],
    index: true,
  },
  priority: {
    type: Number,
    default: 5,
    min: 1,
    max: 10,
    index: true,
  },

  // Attempt history
  attemptHistory: { type: [EscalationAttemptSchema], default: [] },

  // Assignment
  status: {
    type: String,
    enum: ['pending', 'assigned', 'in_progress', 'completed', 'skipped'],
    default: 'pending',
    index: true,
  },
  assignedTo: { type: String, sparse: true, index: true },
  assignedAt: { type: Date },

  // Resolution
  resolutionNotes: { type: String },
  resolvedDisposition: { type: String },
  completedAt: { type: Date },

  // Metadata
  metadata: { type: Schema.Types.Mixed, default: {} },
}, {
  timestamps: true,
  collection: 'humanEscalations',
});

// Compound indexes
HumanEscalationSchema.index({ status: 1, priority: -1, createdAt: 1 });
HumanEscalationSchema.index({ assignedTo: 1, status: 1 });

export const HumanEscalation: Model<IHumanEscalation> = mongoose.model<IHumanEscalation>('HumanEscalation', HumanEscalationSchema);

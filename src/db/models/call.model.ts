import mongoose, { Schema, Document, Model } from 'mongoose';

// Word-level transcript with speaker attribution
export interface ITranscriptWord {
  text: string;
  start: number;      // seconds from call start
  end: number;
  speaker: number;    // Deepgram speaker ID (0, 1, 2...)
  confidence: number;
}

// Transcript entry subdocument
export interface ITranscriptEntry {
  id: string;
  timestamp: number; // seconds from call start
  speaker: 'agent' | 'caller';
  speakerId?: number;           // Deepgram speaker label for caller-side (0, 1, 2...)
  speakerLabel?: string;        // Human-readable: "Patient", "Caregiver 1"
  speakerProfileId?: string;    // Link to VoiceProfile for cross-call ID
  text: string;
  confidence?: number;
  words?: ITranscriptWord[];    // Word-level with per-word speaker
  latencyMs?: number;
  interrupted?: boolean;
}

// Tool call subdocument
export interface IToolCall {
  id: string;
  timestamp: number;
  name: string;
  args: Record<string, unknown>;
  result?: Record<string, unknown>;
  durationMs?: number;
}

// Call metrics subdocument
export interface ICallMetrics {
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  avgLLMLatency: number;
  avgTTSLatency: number;
  avgSTTLatency: number;
  interruptionCount: number;
  silencePercentage: number;
  turnCount: number;
}

// Call outcome types
export type CallOutcome =
  | 'confirmed'
  | 'rescheduled'
  | 'cancelled'
  | 'no_answer'
  | 'failed'
  | 'in_progress'
  | 'voicemail'
  | 'busy'             // Line busy
  | 'disconnected'     // Call dropped mid-conversation
  | 'patient_hangup'   // Patient hung up early
  | 'wrong_number'     // Not the right person
  | 'agent_error'      // Technical failure in agent
  | 'provider_error';  // TTS/STT/LLM service failure

// Call disposition for queue system (maps to CallOutcome but used for retry logic)
export type CallDisposition = CallOutcome;

// Sentiment types
export type CallSentiment = 'positive' | 'neutral' | 'negative';

// Call direction
export type CallDirection = 'inbound' | 'outbound';

// Main call document interface
export interface ICall extends Document {
  // Core identifiers
  callId: string;
  callSid?: string; // Twilio Call SID
  roomName?: string; // LiveKit room name

  // Timing
  startTime: Date;
  endTime?: Date;
  duration: number; // seconds

  // Caller info
  callerPhone: string;
  direction: CallDirection;

  // Patient/appointment context
  patientId?: string;
  patientName?: string;
  appointmentId?: string;
  appointmentDate?: string;
  providerId?: string;
  providerName?: string;

  // Agent info
  agentId: string;
  agentName: string;

  // Outcome and analysis
  outcome: CallOutcome;
  sentiment?: CallSentiment;
  intent?: string;

  // Recording
  hasRecording: boolean;
  audioUrl?: string;
  recordingDuration?: number;

  // Content
  transcript: ITranscriptEntry[];
  toolCalls: IToolCall[];

  // Performance metrics
  metrics: ICallMetrics;

  // Metadata
  metadata: Record<string, unknown>;
  tags: string[];

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}

// Schema for word-level transcript
const TranscriptWordSchema = new Schema<ITranscriptWord>({
  text: { type: String, required: true },
  start: { type: Number, required: true },
  end: { type: Number, required: true },
  speaker: { type: Number, required: true },
  confidence: { type: Number, required: true },
}, { _id: false });

// Schema for transcript entries
const TranscriptEntrySchema = new Schema<ITranscriptEntry>({
  id: { type: String, required: true },
  timestamp: { type: Number, required: true },
  speaker: { type: String, enum: ['agent', 'caller'], required: true },
  speakerId: { type: Number },              // Deepgram speaker ID
  speakerLabel: { type: String },           // Human-readable label
  speakerProfileId: { type: String },       // VoiceProfile reference
  text: { type: String, required: true },
  confidence: { type: Number },
  words: { type: [TranscriptWordSchema], default: undefined }, // Word-level with speaker
  latencyMs: { type: Number },
  interrupted: { type: Boolean, default: false },
}, { _id: false });

// Schema for tool calls
const ToolCallSchema = new Schema<IToolCall>({
  id: { type: String, required: true },
  timestamp: { type: Number, required: true },
  name: { type: String, required: true },
  args: { type: Schema.Types.Mixed, default: {} },
  result: { type: Schema.Types.Mixed },
  durationMs: { type: Number },
}, { _id: false });

// Schema for metrics
const CallMetricsSchema = new Schema<ICallMetrics>({
  totalTokens: { type: Number, default: 0 },
  promptTokens: { type: Number, default: 0 },
  completionTokens: { type: Number, default: 0 },
  avgLLMLatency: { type: Number, default: 0 },
  avgTTSLatency: { type: Number, default: 0 },
  avgSTTLatency: { type: Number, default: 0 },
  interruptionCount: { type: Number, default: 0 },
  silencePercentage: { type: Number, default: 0 },
  turnCount: { type: Number, default: 0 },
}, { _id: false });

// Main call schema
const CallSchema = new Schema<ICall>({
  // Core identifiers
  callId: { type: String, required: true, unique: true, index: true },
  callSid: { type: String, sparse: true, index: true },
  roomName: { type: String, sparse: true },

  // Timing
  startTime: { type: Date, required: true, index: true },
  endTime: { type: Date },
  duration: { type: Number, default: 0 },

  // Caller info
  callerPhone: { type: String, required: true, index: true },
  direction: { type: String, enum: ['inbound', 'outbound'], required: true },

  // Patient/appointment context
  patientId: { type: String, sparse: true, index: true },
  patientName: { type: String },
  appointmentId: { type: String, sparse: true },
  appointmentDate: { type: String },
  providerId: { type: String, sparse: true },
  providerName: { type: String },

  // Agent info
  agentId: { type: String, required: true, index: true },
  agentName: { type: String, required: true },

  // Outcome and analysis
  outcome: {
    type: String,
    enum: [
      'confirmed', 'rescheduled', 'cancelled', 'no_answer', 'failed', 'in_progress', 'voicemail',
      'busy', 'disconnected', 'patient_hangup', 'wrong_number', 'agent_error', 'provider_error'
    ],
    default: 'in_progress',
    index: true,
  },
  sentiment: { type: String, enum: ['positive', 'neutral', 'negative'] },
  intent: { type: String },

  // Recording
  hasRecording: { type: Boolean, default: false },
  audioUrl: { type: String },
  recordingDuration: { type: Number },

  // Content
  transcript: { type: [TranscriptEntrySchema], default: [] },
  toolCalls: { type: [ToolCallSchema], default: [] },

  // Performance metrics
  metrics: { type: CallMetricsSchema, default: () => ({}) },

  // Metadata
  metadata: { type: Schema.Types.Mixed, default: {} },
  tags: { type: [String], default: [] },
}, {
  timestamps: true,
  collection: 'calls',
});

// Compound indexes for common queries
CallSchema.index({ startTime: -1, outcome: 1 });
CallSchema.index({ agentId: 1, startTime: -1 });
CallSchema.index({ patientId: 1, startTime: -1 });
CallSchema.index({ createdAt: -1 });

// Text index for search
CallSchema.index({ patientName: 'text', callerPhone: 'text' });

export const Call: Model<ICall> = mongoose.model<ICall>('Call', CallSchema);

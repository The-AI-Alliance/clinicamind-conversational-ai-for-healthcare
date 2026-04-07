export interface CallRequest {
  to: string;
  from?: string;
  roomName: string;
  callerId?: string;
  timeout?: number;
  machineDetection?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CallStatus {
  callId: string;
  status: 'queued' | 'ringing' | 'in-progress' | 'completed' | 'busy' | 'failed' | 'no-answer' | 'canceled';
  direction: 'inbound' | 'outbound';
  from: string;
  to: string;
  startedAt?: Date;
  answeredAt?: Date;
  endedAt?: Date;
  duration?: number;
  sipUri?: string;
  errorMessage?: string;
}

export interface WebhookResponse {
  action: 'accept' | 'reject' | 'forward';
  sipUri?: string;
  roomName?: string;
  twiml?: string;
}

export interface InboundWebhookPayload {
  callSid: string;
  from: string;
  to: string;
  direction: 'inbound' | 'outbound';
  callStatus: string;
}

export interface StatusWebhookPayload {
  callSid: string;
  callStatus: string;
  duration?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface IPhoneProvider {
  readonly name: string;

  initiateCall(request: CallRequest): Promise<CallStatus>;

  endCall(callId: string): Promise<void>;

  handleInboundWebhook(payload: InboundWebhookPayload): Promise<WebhookResponse>;

  handleStatusWebhook(payload: StatusWebhookPayload): Promise<void>;

  getSipUri(roomName: string): string;

  isHealthy(): Promise<boolean>;
}

export interface BatchCallRequest {
  calls: CallRequest[];
  maxConcurrent?: number;
  delayBetweenCallsMs?: number;
}

export interface BatchCallResult {
  total: number;
  successful: number;
  failed: number;
  results: Array<{
    request: CallRequest;
    status: CallStatus | null;
    error?: string;
  }>;
}

export interface IBatchDialer {
  dialBatch(request: BatchCallRequest): Promise<BatchCallResult>;
  getActiveCallCount(): number;
  cancelBatch(): Promise<void>;
}

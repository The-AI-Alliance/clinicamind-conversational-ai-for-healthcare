import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from 'prom-client';
import { createChildLogger } from './logger.js';

const logger = createChildLogger({ module: 'metrics' });

export const registry = new Registry();

registry.setDefaultLabels({
  service: 'conversational-infra',
});

collectDefaultMetrics({ register: registry });

// Call metrics
export const callsTotal = new Counter({
  name: 'voice_calls_total',
  help: 'Total number of voice calls',
  labelNames: ['direction', 'status'] as const,
  registers: [registry],
});

export const callsActive = new Gauge({
  name: 'voice_calls_active',
  help: 'Number of currently active voice calls',
  registers: [registry],
});

export const callDuration = new Histogram({
  name: 'voice_call_duration_seconds',
  help: 'Duration of voice calls in seconds',
  labelNames: ['direction'] as const,
  buckets: [10, 30, 60, 120, 300, 600, 1200, 1800],
  registers: [registry],
});

// Latency metrics
export const sttLatency = new Histogram({
  name: 'voice_stt_latency_ms',
  help: 'Speech-to-text latency in milliseconds',
  labelNames: ['provider'] as const,
  buckets: [50, 100, 150, 200, 300, 500, 1000],
  registers: [registry],
});

export const ttsLatency = new Histogram({
  name: 'voice_tts_latency_ms',
  help: 'Text-to-speech time-to-first-byte latency in milliseconds',
  labelNames: ['provider'] as const,
  buckets: [20, 50, 80, 100, 150, 200, 500],
  registers: [registry],
});

export const llmLatency = new Histogram({
  name: 'voice_llm_latency_ms',
  help: 'LLM time-to-first-token latency in milliseconds',
  labelNames: ['model'] as const,
  buckets: [100, 200, 300, 500, 750, 1000, 2000],
  registers: [registry],
});

export const e2eLatency = new Histogram({
  name: 'voice_e2e_latency_ms',
  help: 'End-to-end latency from user speech end to agent speech start in milliseconds',
  buckets: [300, 500, 700, 900, 1200, 1500, 2000, 3000],
  registers: [registry],
});

// Error metrics
export const errorsTotal = new Counter({
  name: 'voice_errors_total',
  help: 'Total number of errors',
  labelNames: ['type', 'component'] as const,
  registers: [registry],
});

// STT provider metrics
export const sttProviderStatus = new Gauge({
  name: 'voice_stt_provider_status',
  help: 'STT provider health status (1 = healthy, 0 = unhealthy)',
  labelNames: ['provider'] as const,
  registers: [registry],
});

export const sttProviderFailovers = new Counter({
  name: 'voice_stt_provider_failovers_total',
  help: 'Number of STT provider failovers',
  labelNames: ['from_provider', 'to_provider'] as const,
  registers: [registry],
});

// Interruption metrics
export const interruptionsTotal = new Counter({
  name: 'voice_interruptions_total',
  help: 'Total number of user interruptions',
  registers: [registry],
});

export const interruptionPosition = new Histogram({
  name: 'voice_interruption_position_ms',
  help: 'Position in agent speech when interrupted in milliseconds',
  buckets: [100, 300, 500, 1000, 2000, 5000],
  registers: [registry],
});

// Tool usage metrics
export const toolCallsTotal = new Counter({
  name: 'voice_tool_calls_total',
  help: 'Total number of tool calls',
  labelNames: ['tool', 'status'] as const,
  registers: [registry],
});

export const toolCallDuration = new Histogram({
  name: 'voice_tool_call_duration_ms',
  help: 'Tool call duration in milliseconds',
  labelNames: ['tool'] as const,
  buckets: [50, 100, 200, 500, 1000, 2000, 5000],
  registers: [registry],
});

// Recording metrics
export const recordingsTotal = new Counter({
  name: 'voice_recordings_total',
  help: 'Total number of recordings',
  labelNames: ['status'] as const,
  registers: [registry],
});

export const recordingDuration = new Histogram({
  name: 'voice_recording_duration_seconds',
  help: 'Recording duration in seconds',
  buckets: [30, 60, 120, 300, 600, 1200, 1800],
  registers: [registry],
});

export const recordingSize = new Histogram({
  name: 'voice_recording_size_bytes',
  help: 'Recording file size in bytes',
  buckets: [1e5, 5e5, 1e6, 5e6, 1e7, 5e7, 1e8],
  registers: [registry],
});

// Helpers
export function recordCallStart(direction: 'inbound' | 'outbound'): void {
  callsTotal.inc({ direction, status: 'started' });
  callsActive.inc();
}

export function recordCallEnd(
  direction: 'inbound' | 'outbound',
  status: 'completed' | 'failed' | 'abandoned',
  durationSeconds: number
): void {
  callsTotal.inc({ direction, status });
  callsActive.dec();
  callDuration.observe({ direction }, durationSeconds);
}

export function recordSTTLatency(provider: string, latencyMs: number): void {
  sttLatency.observe({ provider }, latencyMs);
}

export function recordTTSLatency(provider: string, latencyMs: number): void {
  ttsLatency.observe({ provider }, latencyMs);
}

export function recordLLMLatency(model: string, latencyMs: number): void {
  llmLatency.observe({ model }, latencyMs);
}

export function recordE2ELatency(latencyMs: number): void {
  e2eLatency.observe(latencyMs);
}

export function recordError(type: string, component: string): void {
  errorsTotal.inc({ type, component });
}

export function recordInterruption(positionMs: number): void {
  interruptionsTotal.inc();
  interruptionPosition.observe(positionMs);
}

export function recordToolCall(
  tool: string,
  status: 'success' | 'failure',
  durationMs: number
): void {
  toolCallsTotal.inc({ tool, status });
  toolCallDuration.observe({ tool }, durationMs);
}

export function recordRecording(
  status: 'started' | 'completed' | 'failed',
  durationSeconds?: number,
  sizeBytes?: number
): void {
  recordingsTotal.inc({ status });

  if (durationSeconds !== undefined) {
    recordingDuration.observe(durationSeconds);
  }

  if (sizeBytes !== undefined) {
    recordingSize.observe(sizeBytes);
  }
}

export async function getMetrics(): Promise<string> {
  return registry.metrics();
}

export async function getMetricsContentType(): Promise<string> {
  return registry.contentType;
}

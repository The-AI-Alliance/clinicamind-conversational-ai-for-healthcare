/**
 * Alerting Service
 *
 * Sends webhook notifications to Slack and Discord for critical events:
 * - Agent crashes
 * - Call failures
 * - Component failures
 * - High latency conditions
 *
 * All alert calls are fire-and-forget to avoid blocking the main process.
 */

import os from 'node:os';
import { createChildLogger } from './logger.js';
import { getConfig, type Config } from '../config/config.js';

const logger = createChildLogger({ module: 'alerts' });

// ============================================================================
// Alert Types
// ============================================================================

type AlertSeverity = 'critical' | 'error' | 'warning' | 'info';

interface AlertPayload {
  title: string;
  message: string;
  severity: AlertSeverity;
  fields?: Record<string, string | number | boolean | null | undefined>;
  timestamp?: string;
}

// ============================================================================
// Webhook Senders
// ============================================================================

/**
 * Send alert to Slack webhook (fire-and-forget)
 */
async function sendSlackAlert(payload: AlertPayload, config: Config): Promise<void> {
  const webhookUrl = config.alerting.slackWebhookUrl;
  if (!webhookUrl) return;

  const colorMap: Record<AlertSeverity, string> = {
    critical: '#FF0000',
    error: '#E01E5A',
    warning: '#ECB22E',
    info: '#36C5F0',
  };

  const fields = payload.fields
    ? Object.entries(payload.fields)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([title, value]) => ({
          title,
          value: String(value),
          short: true,
        }))
    : undefined;

  const slackPayload = {
    attachments: [
      {
        color: colorMap[payload.severity],
        title: payload.title,
        text: payload.message,
        fields,
        footer: `${os.hostname()} | ${config.env}`,
        ts: Math.floor(Date.now() / 1000),
      },
    ],
  };

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackPayload),
    });

    if (!response.ok) {
      logger.warn({ status: response.status }, 'Slack webhook request failed');
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to send Slack alert');
  }
}

/**
 * Send alert to Discord webhook (fire-and-forget)
 */
async function sendDiscordAlert(payload: AlertPayload, config: Config): Promise<void> {
  const webhookUrl = config.alerting.discordWebhookUrl;
  if (!webhookUrl) return;

  const colorMap: Record<AlertSeverity, number> = {
    critical: 0xff0000,
    error: 0xe01e5a,
    warning: 0xecb22e,
    info: 0x36c5f0,
  };

  const fields = payload.fields
    ? Object.entries(payload.fields)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([name, value]) => ({
          name,
          value: String(value),
          inline: true,
        }))
    : undefined;

  const discordPayload = {
    embeds: [
      {
        title: payload.title,
        description: payload.message,
        color: colorMap[payload.severity],
        fields,
        footer: {
          text: `${os.hostname()} | ${config.env}`,
        },
        timestamp: payload.timestamp || new Date().toISOString(),
      },
    ],
  };

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(discordPayload),
    });

    if (!response.ok) {
      logger.warn({ status: response.status }, 'Discord webhook request failed');
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to send Discord alert');
  }
}

/**
 * Send alert to all configured webhooks (fire-and-forget)
 */
function sendAlert(payload: AlertPayload): void {
  const config = getConfig();

  // Defensive check - alerting config may not be available in all environments
  if (!config.alerting) {
    logger.warn('Alerting config not available - skipping alert');
    return;
  }

  logger.debug(
    {
      hasSlackWebhook: !!config.alerting.slackWebhookUrl,
      hasDiscordWebhook: !!config.alerting.discordWebhookUrl,
    },
    'Sending alert'
  );

  // Fire and forget - don't await
  Promise.all([sendSlackAlert(payload, config), sendDiscordAlert(payload, config)]).catch(
    (error) => {
      logger.warn({ error: error?.message || String(error) }, 'Error sending alerts');
    }
  );
}

// ============================================================================
// Public Alert Functions
// ============================================================================

export interface CrashContext {
  exitCode?: number | null;
  signal?: string | null;
  uptime?: number;
  restartCount?: number;
  lastError?: string;
}

/**
 * Alert when the agent process crashes or becomes unresponsive.
 *
 * @param reason - Description of why the crash occurred
 * @param context - Additional context about the crash
 */
export function alertAgentCrash(reason: string, context: CrashContext = {}): void {
  const config = getConfig();
  if (!config.alerting.alertOnCrash) {
    logger.debug({ reason, context }, 'Agent crash alert suppressed (alertOnCrash=false)');
    return;
  }

  logger.error({ reason, context }, 'Agent crash detected - sending alert');

  sendAlert({
    title: 'Agent Crash',
    message: reason,
    severity: 'critical',
    fields: {
      'Exit Code': context.exitCode ?? 'N/A',
      Signal: context.signal ?? 'N/A',
      'Uptime (s)': context.uptime ?? 'N/A',
      'Restart Count': context.restartCount ?? 'N/A',
      ...(context.lastError ? { 'Last Error': context.lastError.substring(0, 100) } : {}),
    },
  });
}

export interface CallFailureContext {
  callId: string;
  roomName?: string;
  phoneNumber?: string;
  phase?: string;
  duration?: number;
  errorType?: string;
}

/**
 * Alert when a call fails unexpectedly.
 *
 * @param error - The error that caused the failure
 * @param context - Additional context about the call
 */
export function alertCallFailure(error: string, context: CallFailureContext): void {
  const config = getConfig();
  if (!config.alerting.alertOnCallFailure) {
    logger.debug({ error, context }, 'Call failure alert suppressed (alertOnCallFailure=false)');
    return;
  }

  logger.error({ error, context }, 'Call failure detected - sending alert');

  sendAlert({
    title: 'Call Failure',
    message: error,
    severity: 'error',
    fields: {
      'Call ID': context.callId,
      Room: context.roomName,
      Phone: context.phoneNumber,
      Phase: context.phase,
      'Duration (s)': context.duration,
      'Error Type': context.errorType,
    },
  });
}

export interface ComponentDownContext {
  latency?: number;
  lastSuccess?: string;
  errorCount?: number;
}

/**
 * Alert when a critical component (MongoDB, Redis, LiveKit, etc.) goes down.
 *
 * @param component - Name of the component that failed
 * @param error - Description of the failure
 * @param context - Additional context
 */
export function alertComponentDown(
  component: string,
  error: string,
  context: ComponentDownContext = {}
): void {
  logger.error({ component, error, context }, 'Component down detected - sending alert');

  sendAlert({
    title: `Component Down: ${component}`,
    message: error,
    severity: 'critical',
    fields: {
      Component: component,
      'Last Latency (ms)': context.latency,
      'Last Success': context.lastSuccess,
      'Error Count': context.errorCount,
    },
  });
}

export interface LatencyContext {
  callId?: string;
  provider?: string;
  samples?: number;
  p50?: number;
  p95?: number;
}

/**
 * Alert when latency exceeds the configured threshold.
 *
 * @param metric - Name of the latency metric (e.g., 'llm_ttft', 'tts_ttfb')
 * @param valueMs - The latency value in milliseconds
 * @param context - Additional context
 */
export function alertHighLatency(
  metric: string,
  valueMs: number,
  context: LatencyContext = {}
): void {
  const config = getConfig();
  if (valueMs < config.alerting.latencyThresholdMs) {
    return; // Below threshold, no alert needed
  }

  logger.warn({ metric, valueMs, context }, 'High latency detected - sending alert');

  sendAlert({
    title: 'High Latency Alert',
    message: `${metric} latency is ${valueMs}ms (threshold: ${config.alerting.latencyThresholdMs}ms)`,
    severity: 'warning',
    fields: {
      Metric: metric,
      'Value (ms)': valueMs,
      'Threshold (ms)': config.alerting.latencyThresholdMs,
      'Call ID': context.callId,
      Provider: context.provider,
      Samples: context.samples,
      'P50 (ms)': context.p50,
      'P95 (ms)': context.p95,
    },
  });
}

/**
 * Send a custom alert with arbitrary payload.
 * Use this for one-off alerts that don't fit the standard categories.
 *
 * @param title - Alert title
 * @param message - Alert message
 * @param severity - Alert severity level
 * @param fields - Optional key-value fields
 */
export function alertCustom(
  title: string,
  message: string,
  severity: AlertSeverity = 'info',
  fields?: Record<string, string | number | boolean>
): void {
  sendAlert({
    title,
    message,
    severity,
    fields,
  });
}

/**
 * Check if alerting is enabled (at least one webhook configured)
 */
export function isAlertingEnabled(): boolean {
  const config = getConfig();
  return !!(config.alerting.slackWebhookUrl || config.alerting.discordWebhookUrl);
}

export interface AgentStartupContext {
  workerId?: string;
  livekitVersion?: string;
  livekitUrl?: string;
  nodeId?: string;
  restartCount?: number;
}

/**
 * Alert when the agent starts up or restarts.
 * Useful for tracking unexpected restarts and ensuring the agent is running.
 *
 * @param reason - Why the agent started (e.g., 'initial_start', 'restart', 'crash_recovery')
 * @param context - Additional context about the startup
 */
export function alertAgentStartup(reason: string, context: AgentStartupContext = {}): void {
  const isRestart = reason !== 'initial_start';

  logger.info({ reason, context }, 'Agent startup - sending alert');

  sendAlert({
    title: isRestart ? '🔄 Agent Restarted' : '✅ Agent Started',
    message: reason,
    severity: isRestart ? 'warning' : 'info',
    fields: {
      'Worker ID': context.workerId,
      'LiveKit Version': context.livekitVersion,
      'LiveKit URL': context.livekitUrl,
      'Node ID': context.nodeId,
      ...(context.restartCount ? { 'Restart Count': context.restartCount } : {}),
    },
  });
}

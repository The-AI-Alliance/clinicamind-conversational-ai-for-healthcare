#!/usr/bin/env tsx
/**
 * Agent Supervisor
 *
 * Parent process that supervises the LiveKit agent worker, providing:
 * - Automatic restart on crash with exponential backoff
 * - Heartbeat monitoring with watchdog timeout
 * - Crash metrics and logging
 * - Graceful shutdown handling
 *
 * Usage:
 *   pnpm agent:supervised         # Production mode
 *   pnpm agent:supervised:dev     # Development mode with auto-reload
 */

import 'dotenv/config';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createChildLogger } from '../src/observability/logger.js';
import { alertAgentCrash } from '../src/observability/alerts.js';
import { startHealthServer, updateHealthMetrics } from '../src/health/index.js';
import { connectMongoDB } from '../src/db/mongoose.js';
import { getConfig } from '../src/config/config.js';
import { getRedisClient } from '../src/state/redis.client.js';
import { SipClient, type SipDispatchRuleIndividual } from 'livekit-server-sdk';

const logger = createChildLogger({ module: 'agent-supervisor' });

/**
 * Ensure SIP trunks and dispatch rules are configured.
 * LiveKit stores these in Redis, so they can be lost on restart.
 */
async function ensureSipConfig(): Promise<void> {
  const config = getConfig();
  const livekitUrl = config.livekit.url;
  const apiKey = config.livekit.apiKey;
  const apiSecret = config.livekit.apiSecret;
  const phoneNumber = process.env.SIP_PHONE_NUMBER || '+14154294420';

  logger.info({ livekitUrl }, 'Checking SIP configuration...');

  const client = new SipClient(livekitUrl, apiKey, apiSecret);

  const existingTrunks = await client.listSipInboundTrunk();
  const existingRules = await client.listSipDispatchRule();

  logger.info(
    { trunks: existingTrunks.length, rules: existingRules.length },
    'SIP config check'
  );

  // If we have both, we're good
  if (existingTrunks.length > 0 && existingRules.length > 0) {
    logger.info(
      { trunkId: existingTrunks[0]!.sipTrunkId, ruleId: existingRules[0]!.sipDispatchRuleId },
      'SIP configuration OK'
    );
    return;
  }

  // Missing config - need to set up
  logger.warn('SIP configuration missing, setting up...');

  // Clean up any partial config
  for (const trunk of existingTrunks) {
    logger.info({ trunkId: trunk.sipTrunkId }, 'Cleaning up orphaned trunk');
    await client.deleteSipTrunk(trunk.sipTrunkId);
  }
  for (const rule of existingRules) {
    logger.info({ ruleId: rule.sipDispatchRuleId }, 'Cleaning up orphaned rule');
    await client.deleteSipDispatchRule(rule.sipDispatchRuleId);
  }

  // Create inbound trunk
  logger.info({ phoneNumber }, 'Creating inbound SIP trunk');
  const trunk = await client.createSipInboundTrunk(
    'Twilio Inbound',
    [phoneNumber],
    {
      metadata: 'twilio-inbound-noauth',
      krispEnabled: true,
    }
  );
  logger.info({ trunkId: trunk.sipTrunkId }, 'Created SIP trunk');

  // Create dispatch rule
  const dispatchRule: SipDispatchRuleIndividual = {
    type: 'individual',
    roomPrefix: 'room-',
  };
  const rule = await client.createSipDispatchRule(dispatchRule, {
    name: 'Agent Dispatch',
    trunkIds: [trunk.sipTrunkId],
    hidePhoneNumber: false,
  });
  logger.info({ ruleId: rule.sipDispatchRuleId }, 'Created SIP dispatch rule');

  logger.info('SIP configuration setup complete');
}

// Supervisor configuration
const CONFIG = {
  // Maximum restarts within the time window before giving up
  maxRestartsPerWindow: 10,
  restartWindowMs: 5 * 60 * 1000, // 5 minutes

  // Exponential backoff for restarts
  initialBackoffMs: 1000,
  maxBackoffMs: 30000,
  backoffMultiplier: 2,

  // Heartbeat watchdog
  heartbeatIntervalMs: 5000,
  heartbeatTimeoutMs: 30000,

  // Grace period for startup before expecting heartbeats
  startupGracePeriodMs: 15000,
};

interface HeartbeatMessage {
  type: 'heartbeat';
  timestamp: number;
  activeCalls: number;
  memory: number;
}

interface CrashRecord {
  timestamp: number;
  code: number | null;
  signal: NodeJS.Signals | null;
  reason: string;
}

class AgentSupervisor {
  private worker: ChildProcess | null = null;
  private lastHeartbeat: number = 0;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private restartCount: number = 0;
  private currentBackoff: number = CONFIG.initialBackoffMs;
  private crashHistory: CrashRecord[] = [];
  private isShuttingDown: boolean = false;
  private startTime: number = 0;

  constructor() {
    // Handle supervisor shutdown signals
    process.on('SIGINT', () => this.shutdown('SIGINT'));
    process.on('SIGTERM', () => this.shutdown('SIGTERM'));
    process.on('SIGHUP', () => this.shutdown('SIGHUP'));
  }

  async start(): Promise<void> {
    logger.info(
      {
        config: {
          maxRestartsPerWindow: CONFIG.maxRestartsPerWindow,
          restartWindowMs: CONFIG.restartWindowMs,
          heartbeatTimeoutMs: CONFIG.heartbeatTimeoutMs,
        },
      },
      'Agent supervisor starting'
    );

    // Initialize connections and ensure SIP config
    try {
      const config = getConfig();

      // Connect to MongoDB for health checks
      await connectMongoDB(config.mongodb.url);

      // Initialize Redis client (just touch it to create connection)
      getRedisClient();

      // Ensure SIP trunks and dispatch rules are configured
      // This is critical - without SIP config, calls won't connect
      await ensureSipConfig();

      // Start health server on port 9090
      await startHealthServer(9090);
      logger.info({ port: 9090 }, 'Health server started');
    } catch (error) {
      logger.warn({ error }, 'Failed to initialize some health check dependencies');
    }

    this.spawnWorker();
    this.startWatchdog();
  }

  private spawnWorker(): void {
    if (this.isShuttingDown) {
      logger.info('Shutdown in progress, not spawning new worker');
      return;
    }

    // Clean up restart history older than the window
    const now = Date.now();
    this.crashHistory = this.crashHistory.filter(
      (crash) => now - crash.timestamp < CONFIG.restartWindowMs
    );

    // Check if we've exceeded restart limit
    if (this.crashHistory.length >= CONFIG.maxRestartsPerWindow) {
      logger.error(
        {
          restarts: this.crashHistory.length,
          windowMs: CONFIG.restartWindowMs,
          recentCrashes: this.crashHistory.slice(-5),
        },
        'Maximum restart limit exceeded - supervisor giving up'
      );

      // Send critical alert before exiting
      alertAgentCrash('Maximum restart limit exceeded - supervisor giving up', {
        restartCount: this.crashHistory.length,
        lastError: this.crashHistory.slice(-1)[0]?.reason,
      });

      process.exit(1);
    }

    const __dirname = dirname(fileURLToPath(import.meta.url));
    const workerPath = join(__dirname, 'livekit-agent.ts');

    // Pass through command line arguments (like 'start' or 'dev')
    const args = process.argv.slice(2);

    logger.info(
      {
        workerPath,
        args,
        restartCount: this.restartCount,
        backoffMs: this.restartCount > 0 ? this.currentBackoff : 0,
      },
      'Spawning agent worker'
    );

    this.startTime = Date.now();
    this.lastHeartbeat = Date.now(); // Reset heartbeat timer

    // Fork the worker process with IPC channel
    this.worker = fork(workerPath, args, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: {
        ...process.env,
        SUPERVISED: 'true',
      },
    });

    // Handle worker messages (heartbeats)
    this.worker.on('message', (message: unknown) => {
      if (this.isHeartbeat(message)) {
        this.handleHeartbeat(message);
      }
    });

    // Handle worker exit
    this.worker.on('exit', (code, signal) => {
      this.handleWorkerExit(code, signal);
    });

    // Handle worker errors
    this.worker.on('error', (error) => {
      logger.error({ error }, 'Worker process error');
    });
  }

  private isHeartbeat(message: unknown): message is HeartbeatMessage {
    return (
      typeof message === 'object' &&
      message !== null &&
      (message as HeartbeatMessage).type === 'heartbeat'
    );
  }

  private handleHeartbeat(heartbeat: HeartbeatMessage): void {
    this.lastHeartbeat = Date.now();
    const memoryMB = Math.round(heartbeat.memory / 1024 / 1024);

    // Update health server metrics
    updateHealthMetrics(heartbeat.activeCalls, heartbeat.memory);

    logger.debug(
      {
        activeCalls: heartbeat.activeCalls,
        memoryMB,
        latencyMs: this.lastHeartbeat - heartbeat.timestamp,
      },
      'Heartbeat received'
    );

    // Reset backoff on successful heartbeat (worker is healthy)
    if (this.restartCount > 0) {
      this.restartCount = 0;
      this.currentBackoff = CONFIG.initialBackoffMs;
      logger.info('Worker recovered - reset restart counter');
    }
  }

  private handleWorkerExit(code: number | null, signal: NodeJS.Signals | null): void {
    const uptime = Date.now() - this.startTime;
    const reason = signal ? `signal ${signal}` : `exit code ${code}`;

    // Record crash
    this.crashHistory.push({
      timestamp: Date.now(),
      code,
      signal,
      reason,
    });

    logger.warn(
      {
        code,
        signal,
        uptimeMs: uptime,
        restartCount: this.restartCount,
        recentCrashes: this.crashHistory.length,
      },
      `Worker exited: ${reason}`
    );

    // Send alert for unexpected exits (non-zero exit code or signal)
    if (code !== 0 || signal) {
      alertAgentCrash(`Worker exited: ${reason}`, {
        exitCode: code,
        signal,
        uptime: Math.round(uptime / 1000),
        restartCount: this.restartCount,
      });
    }

    this.worker = null;

    if (this.isShuttingDown) {
      logger.info('Shutdown in progress, not restarting worker');
      return;
    }

    // Schedule restart with backoff
    this.restartCount++;
    const backoff = this.currentBackoff;
    this.currentBackoff = Math.min(
      this.currentBackoff * CONFIG.backoffMultiplier,
      CONFIG.maxBackoffMs
    );

    logger.info(
      {
        backoffMs: backoff,
        nextBackoffMs: this.currentBackoff,
        restartCount: this.restartCount,
      },
      'Scheduling worker restart'
    );

    setTimeout(() => this.spawnWorker(), backoff);
  }

  private startWatchdog(): void {
    this.watchdogTimer = setInterval(() => {
      if (!this.worker || this.isShuttingDown) {
        return;
      }

      const now = Date.now();
      const timeSinceStart = now - this.startTime;
      const timeSinceHeartbeat = now - this.lastHeartbeat;

      // Skip watchdog check during startup grace period
      if (timeSinceStart < CONFIG.startupGracePeriodMs) {
        return;
      }

      if (timeSinceHeartbeat > CONFIG.heartbeatTimeoutMs) {
        logger.error(
          {
            timeSinceHeartbeatMs: timeSinceHeartbeat,
            timeoutMs: CONFIG.heartbeatTimeoutMs,
          },
          'Worker heartbeat timeout - killing worker'
        );

        // Send alert for heartbeat timeout
        alertAgentCrash('Worker heartbeat timeout - killing unresponsive worker', {
          uptime: Math.round(timeSinceStart / 1000),
          restartCount: this.restartCount,
          lastError: `No heartbeat for ${Math.round(timeSinceHeartbeat / 1000)}s`,
        });

        // Record as crash
        this.crashHistory.push({
          timestamp: now,
          code: null,
          signal: 'SIGKILL',
          reason: 'heartbeat timeout',
        });

        // Kill the worker
        this.worker.kill('SIGKILL');
      }
    }, CONFIG.heartbeatIntervalMs);
  }

  private async shutdown(signal: string): Promise<void> {
    if (this.isShuttingDown) {
      logger.info('Shutdown already in progress');
      return;
    }

    this.isShuttingDown = true;
    logger.info({ signal }, 'Supervisor shutting down');

    // Stop watchdog
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }

    // Gracefully stop worker
    if (this.worker) {
      logger.info('Sending SIGTERM to worker');
      this.worker.kill('SIGTERM');

      // Wait for graceful shutdown, then force kill
      await new Promise<void>((resolve) => {
        const forceKillTimer = setTimeout(() => {
          if (this.worker) {
            logger.warn('Worker did not exit gracefully, sending SIGKILL');
            this.worker.kill('SIGKILL');
          }
          resolve();
        }, 10000);

        this.worker?.once('exit', () => {
          clearTimeout(forceKillTimer);
          resolve();
        });
      });
    }

    // Log final crash statistics
    if (this.crashHistory.length > 0) {
      logger.info(
        {
          totalCrashes: this.crashHistory.length,
          crashReasons: this.crashHistory.map((c) => c.reason),
        },
        'Supervisor shutdown complete - crash summary'
      );
    } else {
      logger.info('Supervisor shutdown complete - no crashes recorded');
    }

    process.exit(0);
  }
}

// Start supervisor
const supervisor = new AgentSupervisor();
supervisor.start().catch((error) => {
  logger.error({ error }, 'Failed to start supervisor');
  process.exit(1);
});

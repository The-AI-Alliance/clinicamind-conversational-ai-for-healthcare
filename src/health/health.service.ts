import { getRedisClient, getQueueStats } from '../state/redis.client.js';
import { isMongoConnected } from '../db/mongoose.js';
import { RoomServiceClient } from 'livekit-server-sdk';
import { getConfig } from '../config/config.js';
import { logger } from '../observability/logger.js';

export interface ComponentHealth {
  status: 'ok' | 'error' | 'degraded';
  latency?: number;
  message?: string;
  provider?: string;
}

export interface QueueHealth extends ComponentHealth {
  pending?: number;
  retry?: number;
  inProgress?: number;
}

export interface HealthStatus {
  overall: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  version: string;
  uptime: number;
  components: {
    mongodb: ComponentHealth;
    redis: ComponentHealth;
    livekit: ComponentHealth;
    stt: ComponentHealth;
    tts: ComponentHealth;
    llm: ComponentHealth;
    anthropic?: ComponentHealth;
    langfuse?: ComponentHealth;
    queue?: QueueHealth;
  };
}

const startTime = Date.now();

async function checkRedis(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const redis = getRedisClient();
    await redis.ping();
    return {
      status: 'ok',
      latency: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Redis check failed',
    };
  }
}

async function checkMongoDB(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    if (isMongoConnected()) {
      return {
        status: 'ok',
        latency: Date.now() - start,
      };
    }
    return {
      status: 'error',
      message: 'MongoDB not connected',
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'MongoDB check failed',
    };
  }
}

async function checkLiveKit(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const config = getConfig();
    const roomService = new RoomServiceClient(
      config.livekit.url.replace('wss://', 'https://').replace('ws://', 'http://'),
      config.livekit.apiKey,
      config.livekit.apiSecret
    );
    await roomService.listRooms();
    return {
      status: 'ok',
      latency: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'LiveKit check failed',
    };
  }
}

async function checkDeepgram(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const config = getConfig();
    // Simple API key validation - just check if we can reach the API
    const response = await fetch('https://api.deepgram.com/v1/projects', {
      method: 'GET',
      headers: {
        Authorization: `Token ${config.deepgram.apiKey}`,
      },
    });
    if (response.ok || response.status === 200) {
      return {
        status: 'ok',
        latency: Date.now() - start,
        provider: 'deepgram',
      };
    }
    return {
      status: 'degraded',
      message: `HTTP ${response.status}`,
      provider: 'deepgram',
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Deepgram check failed',
      provider: 'deepgram',
    };
  }
}

async function checkCartesia(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const config = getConfig();
    const response = await fetch('https://api.cartesia.ai/voices', {
      method: 'GET',
      headers: {
        'X-API-Key': config.cartesia.apiKey,
        'Cartesia-Version': '2024-06-10',
      },
    });
    if (response.ok) {
      return {
        status: 'ok',
        latency: Date.now() - start,
        provider: 'cartesia',
      };
    }
    return {
      status: 'degraded',
      message: `HTTP ${response.status}`,
      provider: 'cartesia',
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Cartesia check failed',
      provider: 'cartesia',
    };
  }
}

async function checkGroq(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const config = getConfig();
    const response = await fetch('https://api.groq.com/openai/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.groq.apiKey}`,
      },
    });
    if (response.ok) {
      return {
        status: 'ok',
        latency: Date.now() - start,
        provider: 'groq',
      };
    }
    return {
      status: 'degraded',
      message: `HTTP ${response.status}`,
      provider: 'groq',
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Groq check failed',
      provider: 'groq',
    };
  }
}

async function checkAnthropic(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const config = getConfig();
    const apiKey = config.anthropic?.apiKey;
    if (!apiKey) {
      return {
        status: 'ok',
        message: 'Not configured',
        provider: 'anthropic',
      };
    }
    // Simple validation - check models endpoint
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-3-haiku-20240307',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    // 200 = success, 400 = invalid but API reachable
    if (response.ok || response.status === 400) {
      return {
        status: 'ok',
        latency: Date.now() - start,
        provider: 'anthropic',
      };
    }
    return {
      status: 'degraded',
      message: `HTTP ${response.status}`,
      provider: 'anthropic',
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Anthropic check failed',
      provider: 'anthropic',
    };
  }
}

async function checkLangfuse(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    // Use LANGFUSE_BASE_URL env var, fallback to EC2 IP
    const langfuseHost = process.env.LANGFUSE_BASE_URL || 'http://100.48.189.218:3000';
    const response = await fetch(`${langfuseHost}/api/public/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      return {
        status: 'ok',
        latency: Date.now() - start,
      };
    }
    return {
      status: 'degraded',
      message: `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Langfuse unreachable',
    };
  }
}

async function checkQueue(): Promise<QueueHealth> {
  const start = Date.now();
  try {
    const stats = await getQueueStats();
    return {
      status: 'ok',
      latency: Date.now() - start,
      pending: stats.pendingCount,
      retry: stats.retryCount,
      inProgress: stats.inProgressCount,
    };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Queue check failed',
    };
  }
}

export async function getHealthStatus(): Promise<HealthStatus> {
  const [mongodb, redis, livekit, stt, tts, llm, anthropic, langfuse, queue] = await Promise.all([
    checkMongoDB(),
    checkRedis(),
    checkLiveKit(),
    checkDeepgram(),
    checkCartesia(),
    checkGroq(),
    checkAnthropic(),
    checkLangfuse(),
    checkQueue(),
  ]);

  const components = { mongodb, redis, livekit, stt, tts, llm, anthropic, langfuse, queue };

  // Count failures (only core components affect overall status)
  const coreComponents = { mongodb, redis, livekit, stt, tts, llm };
  const failures = Object.values(coreComponents).filter(c => c.status === 'error').length;
  const degraded = Object.values(coreComponents).filter(c => c.status === 'degraded').length;

  let overall: HealthStatus['overall'] = 'healthy';
  if (failures >= 3) {
    overall = 'unhealthy';
  } else if (failures > 0 || degraded > 0) {
    overall = 'degraded';
  }

  return {
    overall,
    timestamp: new Date().toISOString(),
    version: '0.1.0',
    uptime: Math.floor((Date.now() - startTime) / 1000),
    components,
  };
}

export async function isHealthy(): Promise<boolean> {
  try {
    const status = await getHealthStatus();
    return status.overall !== 'unhealthy';
  } catch (error) {
    logger.error({ error }, 'Health check failed');
    return false;
  }
}

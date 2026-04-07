/**
 * Rate Limiter
 *
 * Provides rate limiting for external service providers to prevent
 * overwhelming their APIs and hitting rate limit errors.
 *
 * Uses Redis for distributed rate limiting across multiple workers.
 */

import { createChildLogger } from '../observability/logger.js';
import { checkRateLimit, getRateLimitUsage } from '../state/redis.client.js';

const logger = createChildLogger({ module: 'rate-limiter' });

/**
 * Provider rate limit configuration
 */
export interface ProviderRateLimitConfig {
  /** Provider name (for logging and Redis keys) */
  name: string;
  /** Maximum requests per minute */
  requestsPerMinute: number;
  /** Maximum concurrent requests */
  maxConcurrent: number;
  /** Optional burst allowance (extra requests allowed in short bursts) */
  burstAllowance?: number;
}

/**
 * Default rate limit configurations for known providers
 * Conservative values for 250 calls/day workload
 */
export const DEFAULT_PROVIDER_LIMITS: Record<string, ProviderRateLimitConfig> = {
  deepgram: {
    name: 'deepgram',
    requestsPerMinute: 100,
    maxConcurrent: 10,
    burstAllowance: 20,
  },
  cartesia: {
    name: 'cartesia',
    requestsPerMinute: 60,
    maxConcurrent: 5,
    burstAllowance: 10,
  },
  groq: {
    name: 'groq',
    requestsPerMinute: 100,
    maxConcurrent: 5,
    burstAllowance: 15,
  },
  anthropic: {
    name: 'anthropic',
    requestsPerMinute: 50,
    maxConcurrent: 5,
    burstAllowance: 10,
  },
  livekit: {
    name: 'livekit',
    requestsPerMinute: 200,
    maxConcurrent: 25,
    burstAllowance: 50,
  },
  twilio: {
    name: 'twilio',
    requestsPerMinute: 100,
    maxConcurrent: 10,
    burstAllowance: 20,
  },
};

/**
 * Rate limit check result
 */
export interface RateLimitResult {
  allowed: boolean;
  currentUsage: number;
  limit: number;
  remainingCapacity: number;
  retryAfterMs?: number;
}

/**
 * Rate Limiter class
 */
class RateLimiter {
  private configs: Map<string, ProviderRateLimitConfig> = new Map();
  private concurrentCounts: Map<string, number> = new Map();
  private waitQueues: Map<string, Array<() => void>> = new Map();

  constructor() {
    // Initialize with default configs
    for (const [name, config] of Object.entries(DEFAULT_PROVIDER_LIMITS)) {
      this.configs.set(name, config);
      this.concurrentCounts.set(name, 0);
      this.waitQueues.set(name, []);
    }
  }

  /**
   * Register a custom provider configuration
   */
  registerProvider(config: ProviderRateLimitConfig): void {
    this.configs.set(config.name, config);
    if (!this.concurrentCounts.has(config.name)) {
      this.concurrentCounts.set(config.name, 0);
      this.waitQueues.set(config.name, []);
    }
    logger.info({
      provider: config.name,
      requestsPerMinute: config.requestsPerMinute,
      maxConcurrent: config.maxConcurrent,
    }, 'Provider rate limit registered');
  }

  /**
   * Check if a request to a provider is allowed
   */
  async checkLimit(provider: string): Promise<RateLimitResult> {
    const config = this.configs.get(provider);
    if (!config) {
      // Unknown provider - allow but log warning
      logger.warn({ provider }, 'Unknown provider for rate limiting - allowing');
      return {
        allowed: true,
        currentUsage: 0,
        limit: Infinity,
        remainingCapacity: Infinity,
      };
    }

    // Check per-minute rate limit
    const effectiveLimit = config.requestsPerMinute + (config.burstAllowance ?? 0);
    const withinLimit = await checkRateLimit(provider, effectiveLimit);

    if (!withinLimit) {
      const currentUsage = await getRateLimitUsage(provider);
      return {
        allowed: false,
        currentUsage,
        limit: effectiveLimit,
        remainingCapacity: 0,
        retryAfterMs: 60000 - (Date.now() % 60000), // Time until next minute
      };
    }

    // Check concurrent limit
    const concurrent = this.concurrentCounts.get(provider) ?? 0;
    if (concurrent >= config.maxConcurrent) {
      return {
        allowed: false,
        currentUsage: concurrent,
        limit: config.maxConcurrent,
        remainingCapacity: 0,
        retryAfterMs: 1000, // Suggest short retry for concurrent limit
      };
    }

    const currentUsage = await getRateLimitUsage(provider);

    return {
      allowed: true,
      currentUsage,
      limit: effectiveLimit,
      remainingCapacity: effectiveLimit - currentUsage,
    };
  }

  /**
   * Acquire a rate limit slot for a provider
   * Returns a release function that must be called when done
   */
  async acquire(provider: string): Promise<{
    acquired: boolean;
    release: () => void;
    waitMs?: number;
  }> {
    const result = await this.checkLimit(provider);

    if (!result.allowed) {
      logger.debug({
        provider,
        currentUsage: result.currentUsage,
        limit: result.limit,
        retryAfterMs: result.retryAfterMs,
      }, 'Rate limit not available');

      return {
        acquired: false,
        release: () => {},
        waitMs: result.retryAfterMs,
      };
    }

    // Increment concurrent count
    const current = this.concurrentCounts.get(provider) ?? 0;
    this.concurrentCounts.set(provider, current + 1);

    // Return release function
    const release = () => {
      const count = this.concurrentCounts.get(provider) ?? 0;
      this.concurrentCounts.set(provider, Math.max(0, count - 1));

      // Check if anyone is waiting
      const queue = this.waitQueues.get(provider);
      if (queue && queue.length > 0) {
        const next = queue.shift();
        if (next) {
          process.nextTick(next);
        }
      }
    };

    return {
      acquired: true,
      release,
    };
  }

  /**
   * Wait for rate limit availability and then acquire
   * Useful for non-time-sensitive operations
   */
  async waitAndAcquire(
    provider: string,
    timeoutMs: number = 30000
  ): Promise<{
    acquired: boolean;
    release: () => void;
    waitedMs: number;
  }> {
    const startTime = Date.now();

    // Try immediate acquisition
    let result = await this.acquire(provider);
    if (result.acquired) {
      return {
        acquired: true,
        release: result.release,
        waitedMs: 0,
      };
    }

    // Wait for availability
    return new Promise((resolve) => {
      const checkInterval = setInterval(async () => {
        const elapsed = Date.now() - startTime;

        if (elapsed >= timeoutMs) {
          clearInterval(checkInterval);
          resolve({
            acquired: false,
            release: () => {},
            waitedMs: elapsed,
          });
          return;
        }

        result = await this.acquire(provider);
        if (result.acquired) {
          clearInterval(checkInterval);
          resolve({
            acquired: true,
            release: result.release,
            waitedMs: elapsed,
          });
        }
      }, Math.min(result.waitMs ?? 1000, 1000));

      // Also register in wait queue for faster notification
      const queue = this.waitQueues.get(provider) ?? [];
      queue.push(() => {
        // Notification that a slot may be available
        // The interval will pick it up
      });
    });
  }

  /**
   * Execute a function with rate limiting
   */
  async withRateLimit<T>(
    provider: string,
    fn: () => Promise<T>,
    options?: { timeoutMs?: number; retries?: number }
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? 30000;
    const maxRetries = options?.retries ?? 3;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const { acquired, release, waitedMs } = await this.waitAndAcquire(provider, timeoutMs);

      if (!acquired) {
        logger.warn({
          provider,
          attempt: attempt + 1,
          maxRetries,
          waitedMs,
        }, 'Failed to acquire rate limit slot');
        lastError = new Error(`Rate limit acquisition timeout for ${provider}`);
        continue;
      }

      try {
        const result = await fn();
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        // Check if it's a rate limit error from the provider
        const isRateLimitError = lastError.message.toLowerCase().includes('rate limit') ||
          lastError.message.includes('429') ||
          lastError.message.toLowerCase().includes('too many requests');

        if (isRateLimitError) {
          logger.warn({
            provider,
            attempt: attempt + 1,
            maxRetries,
            error: lastError.message,
          }, 'Provider rate limit hit');
        }

        throw lastError;
      } finally {
        release();
      }
    }

    throw lastError ?? new Error(`Rate limit retries exhausted for ${provider}`);
  }

  /**
   * Get current usage stats for all providers
   */
  async getStats(): Promise<Record<string, {
    currentUsage: number;
    limit: number;
    concurrent: number;
    maxConcurrent: number;
  }>> {
    const stats: Record<string, {
      currentUsage: number;
      limit: number;
      concurrent: number;
      maxConcurrent: number;
    }> = {};

    for (const [name, config] of this.configs) {
      const currentUsage = await getRateLimitUsage(name);
      stats[name] = {
        currentUsage,
        limit: config.requestsPerMinute + (config.burstAllowance ?? 0),
        concurrent: this.concurrentCounts.get(name) ?? 0,
        maxConcurrent: config.maxConcurrent,
      };
    }

    return stats;
  }

  /**
   * Get stats for a specific provider
   */
  async getProviderStats(provider: string): Promise<{
    currentUsage: number;
    limit: number;
    concurrent: number;
    maxConcurrent: number;
    remainingCapacity: number;
  } | null> {
    const config = this.configs.get(provider);
    if (!config) {
      return null;
    }

    const currentUsage = await getRateLimitUsage(provider);
    const limit = config.requestsPerMinute + (config.burstAllowance ?? 0);

    return {
      currentUsage,
      limit,
      concurrent: this.concurrentCounts.get(provider) ?? 0,
      maxConcurrent: config.maxConcurrent,
      remainingCapacity: limit - currentUsage,
    };
  }

  /**
   * Reset rate limit state (for testing)
   */
  reset(): void {
    for (const name of this.configs.keys()) {
      this.concurrentCounts.set(name, 0);
      this.waitQueues.set(name, []);
    }
    logger.info('Rate limiter state reset');
  }
}

// Singleton instance
let rateLimiter: RateLimiter | null = null;

export function getRateLimiter(): RateLimiter {
  if (!rateLimiter) {
    rateLimiter = new RateLimiter();
  }
  return rateLimiter;
}

export { RateLimiter };

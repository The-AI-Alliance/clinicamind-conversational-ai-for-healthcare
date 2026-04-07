/**
 * Circuit Breaker
 *
 * Generic circuit breaker implementation for protecting against cascading failures.
 * Based on the pattern used in the STT failover strategy.
 *
 * States:
 * - CLOSED: Normal operation, requests pass through
 * - OPEN: Failure threshold exceeded, requests fail fast
 * - HALF_OPEN: Testing if service recovered, limited requests allowed
 */

import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'circuit-breaker' });

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerConfig {
  /** Name for logging and metrics */
  name: string;
  /** Number of consecutive failures before opening circuit */
  failureThreshold: number;
  /** Time to wait before moving from open to half-open (ms) */
  resetTimeoutMs: number;
  /** Number of successful requests in half-open to close circuit */
  halfOpenSuccessThreshold: number;
  /** Optional timeout for wrapped operations (ms) */
  operationTimeoutMs?: number;
  /** Called when circuit state changes */
  onStateChange?: (from: CircuitState, to: CircuitState) => void;
}

const DEFAULT_CONFIG: Omit<CircuitBreakerConfig, 'name'> = {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
  halfOpenSuccessThreshold: 2,
};

export interface CircuitBreakerStats {
  state: CircuitState;
  failures: number;
  successes: number;
  lastFailure: number | null;
  lastSuccess: number | null;
  totalRequests: number;
  totalFailures: number;
  totalSuccesses: number;
}

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures: number = 0;
  private halfOpenSuccesses: number = 0;
  private lastFailure: number | null = null;
  private lastSuccess: number | null = null;
  private totalRequests: number = 0;
  private totalFailures: number = 0;
  private totalSuccesses: number = 0;
  private config: Required<Omit<CircuitBreakerConfig, 'onStateChange'>> & {
    onStateChange?: CircuitBreakerConfig['onStateChange'];
  };

  constructor(config: CircuitBreakerConfig) {
    this.config = {
      ...DEFAULT_CONFIG,
      operationTimeoutMs: 0,
      ...config,
    };

    logger.info(
      {
        name: this.config.name,
        failureThreshold: this.config.failureThreshold,
        resetTimeoutMs: this.config.resetTimeoutMs,
      },
      'Circuit breaker initialized'
    );
  }

  /**
   * Execute an operation through the circuit breaker
   */
  async execute<T>(operation: () => Promise<T>): Promise<T> {
    this.totalRequests++;

    // Check if circuit allows request
    if (!this.canExecute()) {
      this.totalFailures++;
      throw new CircuitBreakerOpenError(
        `Circuit breaker '${this.config.name}' is open`,
        this.getTimeUntilReset()
      );
    }

    try {
      // Execute with optional timeout
      const result = await this.executeWithTimeout(operation);

      this.recordSuccess();
      return result;
    } catch (error) {
      this.recordFailure();
      throw error;
    }
  }

  /**
   * Check if the circuit breaker allows a request
   */
  canExecute(): boolean {
    switch (this.state) {
      case 'closed':
        return true;

      case 'open': {
        const timeSinceLastFailure = this.lastFailure
          ? Date.now() - this.lastFailure
          : Infinity;

        if (timeSinceLastFailure >= this.config.resetTimeoutMs) {
          this.transitionTo('half-open');
          return true;
        }
        return false;
      }

      case 'half-open':
        return true;

      default:
        return true;
    }
  }

  /**
   * Record a successful operation
   */
  recordSuccess(): void {
    this.lastSuccess = Date.now();
    this.totalSuccesses++;

    if (this.state === 'half-open') {
      this.halfOpenSuccesses++;

      if (this.halfOpenSuccesses >= this.config.halfOpenSuccessThreshold) {
        this.transitionTo('closed');
        this.failures = 0;
        this.halfOpenSuccesses = 0;
        logger.info(
          { name: this.config.name },
          'Circuit closed after successful recovery'
        );
      }
    } else if (this.state === 'closed') {
      // Decay failures on success
      this.failures = Math.max(0, this.failures - 1);
    }
  }

  /**
   * Record a failed operation
   */
  recordFailure(): void {
    this.failures++;
    this.lastFailure = Date.now();
    this.totalFailures++;

    if (this.state === 'half-open') {
      // Immediate return to open on half-open failure
      this.transitionTo('open');
      this.halfOpenSuccesses = 0;
      logger.warn(
        { name: this.config.name },
        'Circuit opened after half-open failure'
      );
    } else if (
      this.state === 'closed' &&
      this.failures >= this.config.failureThreshold
    ) {
      this.transitionTo('open');
      logger.warn(
        { name: this.config.name, failures: this.failures },
        'Circuit opened after threshold exceeded'
      );
    }
  }

  /**
   * Get current circuit state
   */
  getState(): CircuitState {
    return this.state;
  }

  /**
   * Get circuit breaker statistics
   */
  getStats(): CircuitBreakerStats {
    return {
      state: this.state,
      failures: this.failures,
      successes: this.halfOpenSuccesses,
      lastFailure: this.lastFailure,
      lastSuccess: this.lastSuccess,
      totalRequests: this.totalRequests,
      totalFailures: this.totalFailures,
      totalSuccesses: this.totalSuccesses,
    };
  }

  /**
   * Get time until circuit reset (only meaningful when open)
   */
  getTimeUntilReset(): number {
    if (this.state !== 'open' || !this.lastFailure) {
      return 0;
    }
    const elapsed = Date.now() - this.lastFailure;
    return Math.max(0, this.config.resetTimeoutMs - elapsed);
  }

  /**
   * Manually reset the circuit breaker
   */
  reset(): void {
    logger.info({ name: this.config.name }, 'Circuit breaker manually reset');
    this.transitionTo('closed');
    this.failures = 0;
    this.halfOpenSuccesses = 0;
  }

  /**
   * Force the circuit open (for testing or manual intervention)
   */
  forceOpen(): void {
    logger.info({ name: this.config.name }, 'Circuit breaker forced open');
    this.transitionTo('open');
    this.lastFailure = Date.now();
  }

  private transitionTo(newState: CircuitState): void {
    const oldState = this.state;
    if (oldState === newState) return;

    this.state = newState;

    logger.info(
      { name: this.config.name, from: oldState, to: newState },
      'Circuit breaker state change'
    );

    this.config.onStateChange?.(oldState, newState);
  }

  private async executeWithTimeout<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.config.operationTimeoutMs || this.config.operationTimeoutMs <= 0) {
      return operation();
    }

    return Promise.race([
      operation(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Operation timed out after ${this.config.operationTimeoutMs}ms`)),
          this.config.operationTimeoutMs
        )
      ),
    ]);
  }
}

/**
 * Error thrown when circuit breaker is open
 */
export class CircuitBreakerOpenError extends Error {
  constructor(
    message: string,
    public readonly timeUntilResetMs: number
  ) {
    super(message);
    this.name = 'CircuitBreakerOpenError';
  }
}

/**
 * Create a circuit breaker with LLM-specific defaults
 */
export function createLLMCircuitBreaker(
  name: string = 'llm',
  overrides?: Partial<Omit<CircuitBreakerConfig, 'name'>>
): CircuitBreaker {
  return new CircuitBreaker({
    name,
    failureThreshold: 5,
    resetTimeoutMs: 30000,
    halfOpenSuccessThreshold: 2,
    operationTimeoutMs: 30000, // 30s timeout for LLM calls
    ...overrides,
  });
}

// Singleton instance for the main LLM circuit breaker
let llmCircuitBreaker: CircuitBreaker | null = null;

export function getLLMCircuitBreaker(): CircuitBreaker {
  if (!llmCircuitBreaker) {
    llmCircuitBreaker = createLLMCircuitBreaker();
  }
  return llmCircuitBreaker;
}

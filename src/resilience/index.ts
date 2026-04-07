/**
 * Resilience module
 *
 * Provides patterns for building fault-tolerant systems:
 * - Circuit breaker for protecting against cascading failures
 * - Rate limiter for controlling request rates to external providers
 */

export {
  CircuitBreaker,
  CircuitBreakerOpenError,
  createLLMCircuitBreaker,
  getLLMCircuitBreaker,
  type CircuitBreakerConfig,
  type CircuitBreakerStats,
  type CircuitState,
} from './circuit-breaker.js';

export {
  RateLimiter,
  getRateLimiter,
  DEFAULT_PROVIDER_LIMITS,
  type ProviderRateLimitConfig,
  type RateLimitResult,
} from './rate-limiter.js';

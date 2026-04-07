import {
  ISpeechToText,
  STTConfig,
  STTStream,
  STTStreamEvents,
} from './stt.interface.js';
import { getDeepgramProvider } from './deepgram.provider.js';
import { getNvidiaRivaProvider } from './nvidia-riva.provider.js';
import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'stt-failover' });

export interface CircuitBreakerConfig {
  failureThreshold: number;
  resetTimeoutMs: number;
  halfOpenRequests: number;
}

type CircuitState = 'closed' | 'open' | 'half-open';

interface ProviderCircuitState {
  state: CircuitState;
  failures: number;
  lastFailure: number;
  halfOpenSuccesses: number;
}

const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  resetTimeoutMs: 30000,
  halfOpenRequests: 2,
};

export class STTFailoverStrategy implements ISpeechToText {
  readonly name = 'stt-failover';
  private providers: ISpeechToText[];
  private circuitStates: Map<string, ProviderCircuitState>;
  private config: CircuitBreakerConfig;

  constructor(
    providers?: ISpeechToText[],
    circuitConfig?: Partial<CircuitBreakerConfig>
  ) {
    this.providers = providers ?? [getDeepgramProvider(), getNvidiaRivaProvider()];
    this.config = { ...DEFAULT_CIRCUIT_CONFIG, ...circuitConfig };
    this.circuitStates = new Map();

    for (const provider of this.providers) {
      this.circuitStates.set(provider.name, {
        state: 'closed',
        failures: 0,
        lastFailure: 0,
        halfOpenSuccesses: 0,
      });
    }
  }

  get isAvailable(): boolean {
    return this.providers.some((p) => this.canUseProvider(p));
  }

  private canUseProvider(provider: ISpeechToText): boolean {
    if (!provider.isAvailable) {
      return false;
    }

    const circuit = this.circuitStates.get(provider.name);
    if (!circuit) {
      return true;
    }

    switch (circuit.state) {
      case 'closed':
        return true;

      case 'open': {
        const timeSinceLastFailure = Date.now() - circuit.lastFailure;
        if (timeSinceLastFailure >= this.config.resetTimeoutMs) {
          circuit.state = 'half-open';
          circuit.halfOpenSuccesses = 0;
          logger.info({ provider: provider.name }, 'Circuit moved to half-open');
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

  private recordSuccess(provider: ISpeechToText): void {
    const circuit = this.circuitStates.get(provider.name);
    if (!circuit) return;

    if (circuit.state === 'half-open') {
      circuit.halfOpenSuccesses++;
      if (circuit.halfOpenSuccesses >= this.config.halfOpenRequests) {
        circuit.state = 'closed';
        circuit.failures = 0;
        circuit.halfOpenSuccesses = 0;
        logger.info({ provider: provider.name }, 'Circuit closed after successful recovery');
      }
    } else if (circuit.state === 'closed') {
      circuit.failures = Math.max(0, circuit.failures - 1);
    }
  }

  private recordFailure(provider: ISpeechToText): void {
    const circuit = this.circuitStates.get(provider.name);
    if (!circuit) return;

    circuit.failures++;
    circuit.lastFailure = Date.now();

    if (circuit.state === 'half-open') {
      circuit.state = 'open';
      logger.warn(
        { provider: provider.name },
        'Circuit opened after half-open failure'
      );
    } else if (
      circuit.state === 'closed' &&
      circuit.failures >= this.config.failureThreshold
    ) {
      circuit.state = 'open';
      logger.warn(
        { provider: provider.name, failures: circuit.failures },
        'Circuit opened after threshold exceeded'
      );
    }
  }

  async startStream(config: STTConfig, events: STTStreamEvents): Promise<STTStream> {
    const availableProviders = this.providers.filter((p) => this.canUseProvider(p));

    if (availableProviders.length === 0) {
      throw new Error('No STT providers available');
    }

    let lastError: Error | null = null;

    for (const provider of availableProviders) {
      try {
        logger.debug({ provider: provider.name }, 'Attempting STT provider');

        const wrappedEvents: STTStreamEvents = {
          onTranscript: events.onTranscript,
          onError: (error) => {
            this.recordFailure(provider);
            events.onError(error);
          },
          onClose: events.onClose,
        };

        const stream = await provider.startStream(config, wrappedEvents);

        this.recordSuccess(provider);
        logger.info({ provider: provider.name }, 'STT stream started successfully');

        return stream;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        this.recordFailure(provider);
        logger.warn(
          { provider: provider.name, error: lastError.message },
          'STT provider failed, trying next'
        );
      }
    }

    throw lastError ?? new Error('All STT providers failed');
  }

  async isHealthy(): Promise<boolean> {
    const healthChecks = await Promise.all(
      this.providers.map(async (p) => ({
        name: p.name,
        healthy: await p.isHealthy(),
      }))
    );

    const hasHealthyProvider = healthChecks.some((c) => c.healthy);

    logger.debug({ healthChecks }, 'STT health check results');

    return hasHealthyProvider;
  }

  getProviderStatus(): Array<{
    name: string;
    isAvailable: boolean;
    circuitState: CircuitState;
    failures: number;
  }> {
    return this.providers.map((p) => {
      const circuit = this.circuitStates.get(p.name);
      return {
        name: p.name,
        isAvailable: p.isAvailable,
        circuitState: circuit?.state ?? 'closed',
        failures: circuit?.failures ?? 0,
      };
    });
  }
}

let instance: STTFailoverStrategy | null = null;

export function getSTTProvider(): STTFailoverStrategy {
  if (!instance) {
    instance = new STTFailoverStrategy();
  }
  return instance;
}

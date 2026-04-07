import { createChildLogger } from './logger.js';
import {
  recordSTTLatency,
  recordTTSLatency,
  recordLLMLatency,
  recordE2ELatency,
} from './metrics.js';

const logger = createChildLogger({ module: 'latency-tracker' });

export interface LatencyBudget {
  vadAudioCapture: number;
  networkToSTT: number;
  stt: number;
  networkToLLM: number;
  llmFirstToken: number;
  ttsTTFB: number;
  networkBackBuffer: number;
  total: number;
}

export const DEFAULT_LATENCY_BUDGET: LatencyBudget = {
  vadAudioCapture: 50,
  networkToSTT: 30,
  stt: 200,
  networkToLLM: 30,
  llmFirstToken: 250,
  ttsTTFB: 80,
  networkBackBuffer: 100,
  total: 740,
};

export interface LatencyMeasurement {
  stage: keyof LatencyBudget;
  startTime: number;
  endTime?: number;
  duration?: number;
  provider?: string;
}

export interface TurnLatency {
  turnId: string;
  measurements: Map<keyof LatencyBudget, LatencyMeasurement>;
  totalLatency?: number;
  withinBudget?: boolean;
}

export class LatencyTracker {
  private budget: LatencyBudget;
  private currentTurn: TurnLatency | null = null;
  private turnHistory: TurnLatency[] = [];
  private callId: string;

  constructor(callId: string, budget?: Partial<LatencyBudget>) {
    this.callId = callId;
    this.budget = { ...DEFAULT_LATENCY_BUDGET, ...budget };
  }

  startTurn(turnId: string): void {
    this.currentTurn = {
      turnId,
      measurements: new Map(),
    };

    logger.debug({ callId: this.callId, turnId }, 'Turn started');
  }

  startMeasurement(
    stage: keyof LatencyBudget,
    provider?: string
  ): void {
    if (!this.currentTurn) {
      logger.warn({ stage }, 'No active turn for measurement');
      return;
    }

    this.currentTurn.measurements.set(stage, {
      stage,
      startTime: performance.now(),
      provider,
    });
  }

  endMeasurement(stage: keyof LatencyBudget): number {
    if (!this.currentTurn) {
      logger.warn({ stage }, 'No active turn for measurement');
      return 0;
    }

    const measurement = this.currentTurn.measurements.get(stage);
    if (!measurement) {
      logger.warn({ stage }, 'Measurement not started');
      return 0;
    }

    measurement.endTime = performance.now();
    measurement.duration = measurement.endTime - measurement.startTime;

    this.reportMetric(stage, measurement.duration, measurement.provider);

    const budgetValue = this.budget[stage];
    const overBudget = measurement.duration > budgetValue;

    if (overBudget) {
      logger.warn(
        {
          callId: this.callId,
          turnId: this.currentTurn.turnId,
          stage,
          duration: measurement.duration,
          budget: budgetValue,
          overBy: measurement.duration - budgetValue,
        },
        'Latency exceeded budget'
      );
    }

    return measurement.duration;
  }

  endTurn(): TurnLatency | null {
    if (!this.currentTurn) {
      return null;
    }

    let totalLatency = 0;
    for (const measurement of this.currentTurn.measurements.values()) {
      if (measurement.duration) {
        totalLatency += measurement.duration;
      }
    }

    this.currentTurn.totalLatency = totalLatency;
    this.currentTurn.withinBudget = totalLatency <= this.budget.total;

    recordE2ELatency(totalLatency);

    logger.info(
      {
        callId: this.callId,
        turnId: this.currentTurn.turnId,
        totalLatency,
        budget: this.budget.total,
        withinBudget: this.currentTurn.withinBudget,
      },
      'Turn completed'
    );

    const completedTurn = this.currentTurn;
    this.turnHistory.push(completedTurn);
    this.currentTurn = null;

    return completedTurn;
  }

  private reportMetric(
    stage: keyof LatencyBudget,
    duration: number,
    provider?: string
  ): void {
    switch (stage) {
      case 'stt':
        recordSTTLatency(provider ?? 'unknown', duration);
        break;
      case 'llmFirstToken':
        recordLLMLatency(provider ?? 'claude-sonnet', duration);
        break;
      case 'ttsTTFB':
        recordTTSLatency(provider ?? 'cartesia', duration);
        break;
    }
  }

  getStats(): {
    totalTurns: number;
    averageLatency: number;
    p50Latency: number;
    p95Latency: number;
    p99Latency: number;
    turnsWithinBudget: number;
    budgetComplianceRate: number;
    stageBreakdown: Record<string, { average: number; max: number }>;
  } {
    if (this.turnHistory.length === 0) {
      return {
        totalTurns: 0,
        averageLatency: 0,
        p50Latency: 0,
        p95Latency: 0,
        p99Latency: 0,
        turnsWithinBudget: 0,
        budgetComplianceRate: 0,
        stageBreakdown: {},
      };
    }

    const latencies = this.turnHistory
      .map((t) => t.totalLatency ?? 0)
      .sort((a, b) => a - b);

    const totalTurns = latencies.length;
    const averageLatency = latencies.reduce((a, b) => a + b, 0) / totalTurns;
    const p50Latency = this.percentile(latencies, 50);
    const p95Latency = this.percentile(latencies, 95);
    const p99Latency = this.percentile(latencies, 99);
    const turnsWithinBudget = this.turnHistory.filter((t) => t.withinBudget).length;
    const budgetComplianceRate = turnsWithinBudget / totalTurns;

    const stageBreakdown: Record<string, { average: number; max: number }> = {};

    for (const stage of Object.keys(this.budget) as Array<keyof LatencyBudget>) {
      const stageDurations = this.turnHistory
        .map((t) => t.measurements.get(stage)?.duration ?? 0)
        .filter((d) => d > 0);

      if (stageDurations.length > 0) {
        stageBreakdown[stage] = {
          average: stageDurations.reduce((a, b) => a + b, 0) / stageDurations.length,
          max: Math.max(...stageDurations),
        };
      }
    }

    return {
      totalTurns,
      averageLatency,
      p50Latency,
      p95Latency,
      p99Latency,
      turnsWithinBudget,
      budgetComplianceRate,
      stageBreakdown,
    };
  }

  private percentile(sortedArray: number[], p: number): number {
    const index = Math.ceil((p / 100) * sortedArray.length) - 1;
    return sortedArray[Math.max(0, index)] ?? 0;
  }

  getTurnHistory(): TurnLatency[] {
    return [...this.turnHistory];
  }

  getBudget(): LatencyBudget {
    return { ...this.budget };
  }

  isWithinBudget(): boolean {
    if (!this.currentTurn) {
      return true;
    }

    let totalSoFar = 0;
    for (const measurement of this.currentTurn.measurements.values()) {
      if (measurement.duration) {
        totalSoFar += measurement.duration;
      }
    }

    return totalSoFar <= this.budget.total;
  }
}

const trackers = new Map<string, LatencyTracker>();

export function getLatencyTracker(
  callId: string,
  budget?: Partial<LatencyBudget>
): LatencyTracker {
  let tracker = trackers.get(callId);

  if (!tracker) {
    tracker = new LatencyTracker(callId, budget);
    trackers.set(callId, tracker);
  }

  return tracker;
}

export function removeLatencyTracker(callId: string): void {
  trackers.delete(callId);
}

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  LatencyTracker,
  DEFAULT_LATENCY_BUDGET,
} from '../../src/observability/latency-tracker.js';

// Mock the metrics module
vi.mock('../../src/observability/metrics.js', () => ({
  recordSTTLatency: vi.fn(),
  recordTTSLatency: vi.fn(),
  recordLLMLatency: vi.fn(),
  recordE2ELatency: vi.fn(),
}));

describe('LatencyTracker', () => {
  let tracker: LatencyTracker;

  beforeEach(() => {
    tracker = new LatencyTracker('test-call');
  });

  describe('budget', () => {
    it('should use default budget', () => {
      const budget = tracker.getBudget();
      expect(budget).toEqual(DEFAULT_LATENCY_BUDGET);
    });

    it('should allow custom budget', () => {
      const customTracker = new LatencyTracker('test-call', {
        stt: 300,
        total: 1000,
      });

      const budget = customTracker.getBudget();
      expect(budget.stt).toBe(300);
      expect(budget.total).toBe(1000);
      expect(budget.llmFirstToken).toBe(DEFAULT_LATENCY_BUDGET.llmFirstToken);
    });
  });

  describe('turn tracking', () => {
    it('should track a complete turn', () => {
      tracker.startTurn('turn-1');

      tracker.startMeasurement('vadAudioCapture');
      tracker.endMeasurement('vadAudioCapture');

      tracker.startMeasurement('stt', 'deepgram');
      tracker.endMeasurement('stt');

      tracker.startMeasurement('llmFirstToken', 'claude-sonnet');
      tracker.endMeasurement('llmFirstToken');

      tracker.startMeasurement('ttsTTFB', 'cartesia');
      tracker.endMeasurement('ttsTTFB');

      const turnResult = tracker.endTurn();

      expect(turnResult).toBeDefined();
      expect(turnResult?.turnId).toBe('turn-1');
      expect(turnResult?.totalLatency).toBeGreaterThan(0);
      expect(turnResult?.measurements.size).toBe(4);
    });

    it('should maintain turn history', () => {
      // First turn
      tracker.startTurn('turn-1');
      tracker.startMeasurement('stt');
      tracker.endMeasurement('stt');
      tracker.endTurn();

      // Second turn
      tracker.startTurn('turn-2');
      tracker.startMeasurement('stt');
      tracker.endMeasurement('stt');
      tracker.endTurn();

      const history = tracker.getTurnHistory();
      expect(history).toHaveLength(2);
      expect(history[0]?.turnId).toBe('turn-1');
      expect(history[1]?.turnId).toBe('turn-2');
    });
  });

  describe('statistics', () => {
    it('should return empty stats when no turns', () => {
      const stats = tracker.getStats();

      expect(stats.totalTurns).toBe(0);
      expect(stats.averageLatency).toBe(0);
      expect(stats.budgetComplianceRate).toBe(0);
    });

    it('should calculate statistics correctly', () => {
      // Simulate multiple turns with varying latencies
      for (let i = 0; i < 10; i++) {
        tracker.startTurn(`turn-${i}`);
        tracker.startMeasurement('stt');
        // Simulate some latency
        tracker.endMeasurement('stt');
        tracker.endTurn();
      }

      const stats = tracker.getStats();

      expect(stats.totalTurns).toBe(10);
      expect(stats.averageLatency).toBeGreaterThanOrEqual(0);
      expect(stats.p50Latency).toBeGreaterThanOrEqual(0);
      expect(stats.p95Latency).toBeGreaterThanOrEqual(0);
      expect(stats.p99Latency).toBeGreaterThanOrEqual(0);
    });
  });

  describe('budget compliance', () => {
    it('should track budget compliance', () => {
      tracker.startTurn('turn-1');

      // With no measurements, should be within budget
      expect(tracker.isWithinBudget()).toBe(true);
    });
  });
});

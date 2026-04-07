import { createChildLogger } from '../observability/logger.js';
import { ConversationStateMachine } from './conversation-state.js';

const logger = createChildLogger({ module: 'interruption-handler' });

export interface InterruptionConfig {
  minSpeechDurationMs: number;
  interruptionThresholdMs: number;
  cooldownMs: number;
  allowBargeIn: boolean;
}

export interface InterruptionEvent {
  type: 'user_interrupt' | 'agent_yield' | 'agent_resume';
  timestamp: number;
  audioPositionMs: number;
  reason?: string;
}

const DEFAULT_CONFIG: InterruptionConfig = {
  minSpeechDurationMs: 300,
  interruptionThresholdMs: 200,
  cooldownMs: 500,
  allowBargeIn: true,
};

export class InterruptionHandler {
  private config: InterruptionConfig;
  private isAgentSpeaking = false;
  private agentSpeechStartTime = 0;
  private lastInterruptionTime = 0;
  private audioPlaybackPosition = 0;
  private pendingAudioChunks: Buffer[] = [];
  private events: InterruptionEvent[] = [];
  private stateMachine: ConversationStateMachine;
  private onInterrupt?: () => void;
  private onResume?: () => void;

  constructor(
    stateMachine: ConversationStateMachine,
    config?: Partial<InterruptionConfig>,
    callbacks?: {
      onInterrupt?: () => void;
      onResume?: () => void;
    }
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.stateMachine = stateMachine;
    this.onInterrupt = callbacks?.onInterrupt;
    this.onResume = callbacks?.onResume;
  }

  startAgentSpeech(): void {
    this.isAgentSpeaking = true;
    this.agentSpeechStartTime = Date.now();
    this.audioPlaybackPosition = 0;
    this.pendingAudioChunks = [];
    this.stateMachine.setTurnState('speaking');

    logger.debug('Agent speech started');
  }

  endAgentSpeech(): void {
    this.isAgentSpeaking = false;
    this.agentSpeechStartTime = 0;
    this.audioPlaybackPosition = 0;
    this.pendingAudioChunks = [];

    if (this.stateMachine.getTurnState() === 'speaking') {
      this.stateMachine.setTurnState('idle');
    }

    logger.debug('Agent speech ended');
  }

  queueAudioChunk(chunk: Buffer): void {
    this.pendingAudioChunks.push(chunk);
  }

  updatePlaybackPosition(positionMs: number): void {
    this.audioPlaybackPosition = positionMs;
  }

  handleUserSpeechDetected(speechDurationMs: number): boolean {
    if (!this.config.allowBargeIn) {
      return false;
    }

    if (!this.isAgentSpeaking) {
      return false;
    }

    if (speechDurationMs < this.config.minSpeechDurationMs) {
      return false;
    }

    const now = Date.now();
    if (now - this.lastInterruptionTime < this.config.cooldownMs) {
      logger.debug('Interruption blocked by cooldown');
      return false;
    }

    const agentSpeechDuration = now - this.agentSpeechStartTime;
    if (agentSpeechDuration < this.config.interruptionThresholdMs) {
      logger.debug('Agent speech too short to interrupt');
      return false;
    }

    return this.triggerInterruption('user_speech');
  }

  private triggerInterruption(reason: string): boolean {
    const now = Date.now();

    const event: InterruptionEvent = {
      type: 'user_interrupt',
      timestamp: now,
      audioPositionMs: this.audioPlaybackPosition,
      reason,
    };

    this.events.push(event);
    this.lastInterruptionTime = now;
    this.isAgentSpeaking = false;
    this.stateMachine.setTurnState('interrupted');

    logger.info(
      { audioPositionMs: this.audioPlaybackPosition, reason },
      'User interrupted agent'
    );

    this.onInterrupt?.();

    return true;
  }

  yieldToUser(): void {
    if (!this.isAgentSpeaking) {
      return;
    }

    const event: InterruptionEvent = {
      type: 'agent_yield',
      timestamp: Date.now(),
      audioPositionMs: this.audioPlaybackPosition,
      reason: 'agent_decision',
    };

    this.events.push(event);
    this.isAgentSpeaking = false;
    this.stateMachine.setTurnState('listening');

    logger.debug('Agent yielded to user');
  }

  resumeSpeaking(): void {
    const event: InterruptionEvent = {
      type: 'agent_resume',
      timestamp: Date.now(),
      audioPositionMs: 0,
    };

    this.events.push(event);
    this.isAgentSpeaking = true;
    this.agentSpeechStartTime = Date.now();
    this.audioPlaybackPosition = 0;
    this.stateMachine.setTurnState('speaking');

    logger.debug('Agent resumed speaking');

    this.onResume?.();
  }

  getUnplayedAudio(): Buffer[] {
    return [...this.pendingAudioChunks];
  }

  clearPendingAudio(): void {
    this.pendingAudioChunks = [];
  }

  isCurrentlySpeaking(): boolean {
    return this.isAgentSpeaking;
  }

  canStartSpeaking(): boolean {
    const now = Date.now();
    return now - this.lastInterruptionTime >= this.config.cooldownMs;
  }

  getInterruptionHistory(): InterruptionEvent[] {
    return [...this.events];
  }

  getStats(): {
    totalInterruptions: number;
    averageInterruptionPosition: number;
    interruptionRate: number;
  } {
    const interrupts = this.events.filter((e) => e.type === 'user_interrupt');
    const totalInterruptions = interrupts.length;

    const averageInterruptionPosition =
      totalInterruptions > 0
        ? interrupts.reduce((sum, e) => sum + e.audioPositionMs, 0) / totalInterruptions
        : 0;

    const totalSpeechAttempts = this.events.filter(
      (e) => e.type === 'agent_resume' || e.type === 'user_interrupt'
    ).length;

    const interruptionRate =
      totalSpeechAttempts > 0 ? totalInterruptions / totalSpeechAttempts : 0;

    return {
      totalInterruptions,
      averageInterruptionPosition,
      interruptionRate,
    };
  }
}

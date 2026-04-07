import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'conversation-state' });

export type ConversationPhase =
  | 'greeting'
  | 'identification'
  | 'intent_discovery'
  | 'action_execution'
  | 'confirmation'
  | 'farewell'
  | 'error_recovery';

export type TurnState =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'interrupted';

export interface ConversationTurn {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  metadata?: {
    confidence?: number;
    latencyMs?: number;
    interrupted?: boolean;
    toolCalls?: Array<{
      name: string;
      args: Record<string, unknown>;
      result?: unknown;
    }>;
  };
}

export interface PatientContext {
  id?: string;
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  phoneNumber?: string;
  email?: string;
  verified: boolean;
}

export interface AppointmentContext {
  id?: string;
  providerId?: string;
  providerName?: string;
  scheduledAt?: Date;
  type?: string;
  status?: 'scheduled' | 'confirmed' | 'cancelled' | 'rescheduled';
}

export interface ConversationContext {
  callId: string;
  roomName: string;
  direction: 'inbound' | 'outbound';
  phase: ConversationPhase;
  turnState: TurnState;
  turns: ConversationTurn[];
  patient: PatientContext;
  appointment: AppointmentContext;
  intent?: string;
  errorCount: number;
  startedAt: Date;
  lastActivityAt: Date;
  metadata: Record<string, unknown>;
}

export interface StateTransition {
  from: ConversationPhase;
  to: ConversationPhase;
  trigger: string;
  timestamp: Date;
}

export class ConversationStateMachine {
  private context: ConversationContext;
  private transitions: StateTransition[] = [];
  private onPhaseChange?: (phase: ConversationPhase, context: ConversationContext) => void;

  constructor(
    callId: string,
    roomName: string,
    direction: 'inbound' | 'outbound',
    onPhaseChange?: (phase: ConversationPhase, context: ConversationContext) => void
  ) {
    this.context = {
      callId,
      roomName,
      direction,
      phase: 'greeting',
      turnState: 'idle',
      turns: [],
      patient: { verified: false },
      appointment: {},
      errorCount: 0,
      startedAt: new Date(),
      lastActivityAt: new Date(),
      metadata: {},
    };
    this.onPhaseChange = onPhaseChange;
    logger.info({ callId, roomName, direction }, 'Conversation state machine initialized');
  }

  getContext(): ConversationContext {
    return { ...this.context };
  }

  getPhase(): ConversationPhase {
    return this.context.phase;
  }

  getTurnState(): TurnState {
    return this.context.turnState;
  }

  setTurnState(state: TurnState): void {
    logger.debug({ from: this.context.turnState, to: state }, 'Turn state changed');
    this.context.turnState = state;
    this.context.lastActivityAt = new Date();
  }

  transitionTo(phase: ConversationPhase, trigger: string): boolean {
    const validTransitions = this.getValidTransitions();

    if (!validTransitions.includes(phase)) {
      logger.warn(
        { currentPhase: this.context.phase, requestedPhase: phase, trigger },
        'Invalid phase transition attempted'
      );
      return false;
    }

    const transition: StateTransition = {
      from: this.context.phase,
      to: phase,
      trigger,
      timestamp: new Date(),
    };

    this.transitions.push(transition);
    this.context.phase = phase;
    this.context.lastActivityAt = new Date();

    logger.info(
      { from: transition.from, to: transition.to, trigger },
      'Phase transitioned'
    );

    this.onPhaseChange?.(phase, this.context);
    return true;
  }

  private getValidTransitions(): ConversationPhase[] {
    const transitionMap: Record<ConversationPhase, ConversationPhase[]> = {
      greeting: ['identification', 'intent_discovery', 'error_recovery'],
      identification: ['intent_discovery', 'greeting', 'error_recovery'],
      intent_discovery: ['action_execution', 'identification', 'error_recovery'],
      action_execution: ['confirmation', 'intent_discovery', 'error_recovery'],
      confirmation: ['farewell', 'action_execution', 'intent_discovery', 'error_recovery'],
      farewell: [],
      error_recovery: ['greeting', 'identification', 'intent_discovery', 'farewell'],
    };

    return transitionMap[this.context.phase];
  }

  addTurn(turn: Omit<ConversationTurn, 'id' | 'timestamp'>): ConversationTurn {
    const newTurn: ConversationTurn = {
      ...turn,
      id: `turn-${this.context.turns.length + 1}`,
      timestamp: new Date(),
    };

    this.context.turns.push(newTurn);
    this.context.lastActivityAt = new Date();

    logger.debug(
      { turnId: newTurn.id, role: newTurn.role, contentLength: newTurn.content.length },
      'Turn added'
    );

    return newTurn;
  }

  getConversationHistory(): ConversationTurn[] {
    return [...this.context.turns];
  }

  setPatientContext(patient: Partial<PatientContext>): void {
    this.context.patient = { ...this.context.patient, ...patient };
    this.context.lastActivityAt = new Date();

    logger.debug({ patient: this.context.patient }, 'Patient context updated');
  }

  setAppointmentContext(appointment: Partial<AppointmentContext>): void {
    this.context.appointment = { ...this.context.appointment, ...appointment };
    this.context.lastActivityAt = new Date();

    logger.debug({ appointment: this.context.appointment }, 'Appointment context updated');
  }

  setIntent(intent: string): void {
    this.context.intent = intent;
    this.context.lastActivityAt = new Date();

    logger.info({ intent }, 'Intent set');
  }

  recordError(): void {
    this.context.errorCount++;
    this.context.lastActivityAt = new Date();

    logger.warn({ errorCount: this.context.errorCount }, 'Error recorded');

    if (this.context.errorCount >= 3) {
      this.transitionTo('error_recovery', 'max_errors_reached');
    }
  }

  clearErrors(): void {
    this.context.errorCount = 0;
  }

  setMetadata(key: string, value: unknown): void {
    this.context.metadata[key] = value;
  }

  getMetadata<T>(key: string): T | undefined {
    return this.context.metadata[key] as T | undefined;
  }

  getTransitionHistory(): StateTransition[] {
    return [...this.transitions];
  }

  toJSON(): object {
    return {
      context: this.context,
      transitions: this.transitions,
    };
  }
}

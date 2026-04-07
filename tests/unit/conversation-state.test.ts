import { describe, it, expect, beforeEach } from 'vitest';
import { ConversationStateMachine } from '../../src/agent/conversation-state.js';

describe('ConversationStateMachine', () => {
  let stateMachine: ConversationStateMachine;

  beforeEach(() => {
    stateMachine = new ConversationStateMachine(
      'test-call-id',
      'test-room',
      'inbound'
    );
  });

  describe('initialization', () => {
    it('should initialize with correct default state', () => {
      const context = stateMachine.getContext();

      expect(context.callId).toBe('test-call-id');
      expect(context.roomName).toBe('test-room');
      expect(context.direction).toBe('inbound');
      expect(context.phase).toBe('greeting');
      expect(context.turnState).toBe('idle');
      expect(context.turns).toHaveLength(0);
      expect(context.patient.verified).toBe(false);
      expect(context.errorCount).toBe(0);
    });
  });

  describe('phase transitions', () => {
    it('should allow valid transitions from greeting', () => {
      const success = stateMachine.transitionTo('identification', 'user_request');
      expect(success).toBe(true);
      expect(stateMachine.getPhase()).toBe('identification');
    });

    it('should reject invalid transitions', () => {
      const success = stateMachine.transitionTo('farewell', 'invalid');
      expect(success).toBe(false);
      expect(stateMachine.getPhase()).toBe('greeting');
    });

    it('should track transition history', () => {
      stateMachine.transitionTo('identification', 'user_request');
      stateMachine.transitionTo('intent_discovery', 'verified');

      const history = stateMachine.getTransitionHistory();
      expect(history).toHaveLength(2);
      expect(history[0]?.from).toBe('greeting');
      expect(history[0]?.to).toBe('identification');
      expect(history[1]?.from).toBe('identification');
      expect(history[1]?.to).toBe('intent_discovery');
    });
  });

  describe('turn management', () => {
    it('should add turns correctly', () => {
      const turn = stateMachine.addTurn({
        role: 'user',
        content: 'Hello',
      });

      expect(turn.id).toBe('turn-1');
      expect(turn.role).toBe('user');
      expect(turn.content).toBe('Hello');
      expect(turn.timestamp).toBeDefined();
    });

    it('should maintain conversation history', () => {
      stateMachine.addTurn({ role: 'assistant', content: 'Hello!' });
      stateMachine.addTurn({ role: 'user', content: 'Hi' });
      stateMachine.addTurn({ role: 'assistant', content: 'How can I help?' });

      const history = stateMachine.getConversationHistory();
      expect(history).toHaveLength(3);
      expect(history[0]?.role).toBe('assistant');
      expect(history[1]?.role).toBe('user');
      expect(history[2]?.role).toBe('assistant');
    });
  });

  describe('patient context', () => {
    it('should update patient context', () => {
      stateMachine.setPatientContext({
        id: 'patient-123',
        firstName: 'John',
        lastName: 'Doe',
        verified: true,
      });

      const context = stateMachine.getContext();
      expect(context.patient.id).toBe('patient-123');
      expect(context.patient.firstName).toBe('John');
      expect(context.patient.lastName).toBe('Doe');
      expect(context.patient.verified).toBe(true);
    });
  });

  describe('error handling', () => {
    it('should record errors', () => {
      stateMachine.recordError();
      expect(stateMachine.getContext().errorCount).toBe(1);

      stateMachine.recordError();
      expect(stateMachine.getContext().errorCount).toBe(2);
    });

    it('should transition to error recovery after max errors', () => {
      stateMachine.recordError();
      stateMachine.recordError();
      stateMachine.recordError();

      expect(stateMachine.getPhase()).toBe('error_recovery');
    });

    it('should clear errors', () => {
      stateMachine.recordError();
      stateMachine.recordError();
      stateMachine.clearErrors();

      expect(stateMachine.getContext().errorCount).toBe(0);
    });
  });

  describe('turn state', () => {
    it('should update turn state', () => {
      stateMachine.setTurnState('listening');
      expect(stateMachine.getTurnState()).toBe('listening');

      stateMachine.setTurnState('processing');
      expect(stateMachine.getTurnState()).toBe('processing');

      stateMachine.setTurnState('speaking');
      expect(stateMachine.getTurnState()).toBe('speaking');
    });
  });

  describe('metadata', () => {
    it('should set and get metadata', () => {
      stateMachine.setMetadata('customKey', { value: 123 });

      const retrieved = stateMachine.getMetadata<{ value: number }>('customKey');
      expect(retrieved?.value).toBe(123);
    });
  });
});

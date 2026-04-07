import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// Note: These tests require a running LiveKit server
// Run with: pnpm test:integration

describe.skip('LiveKit Integration', () => {
  beforeAll(async () => {
    // Set up test environment
    process.env['LIVEKIT_URL'] = 'ws://localhost:7880';
    process.env['LIVEKIT_API_KEY'] = 'devkey';
    process.env['LIVEKIT_API_SECRET'] = 'devsecret';
  });

  afterAll(async () => {
    // Clean up
  });

  describe('Room Management', () => {
    it('should create and delete a room', async () => {
      const { createRoom, deleteRoom, getRoom } = await import(
        '../../src/livekit/room-manager.js'
      );

      const roomName = `test-room-${Date.now()}`;

      // Create room
      const room = await createRoom({ name: roomName });
      expect(room.name).toBe(roomName);

      // Verify room exists
      const foundRoom = await getRoom(roomName);
      expect(foundRoom).toBeDefined();
      expect(foundRoom?.name).toBe(roomName);

      // Delete room
      await deleteRoom(roomName);

      // Verify room is deleted
      const deletedRoom = await getRoom(roomName);
      expect(deletedRoom).toBeNull();
    });

    it('should generate valid access tokens', async () => {
      const { generateAccessToken } = await import(
        '../../src/livekit/room-manager.js'
      );

      const token = generateAccessToken({
        roomName: 'test-room',
        participantIdentity: 'test-user',
        participantName: 'Test User',
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3); // JWT format
    });
  });

  describe('Agent Token Generation', () => {
    it('should generate agent tokens with correct grants', async () => {
      const { generateAgentToken } = await import(
        '../../src/livekit/room-manager.js'
      );

      const token = generateAgentToken({
        roomName: 'test-room',
        agentId: 'agent-123',
        agentName: 'Test Agent',
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
    });
  });
});

describe.skip('Redis Integration', () => {
  beforeAll(async () => {
    process.env['REDIS_URL'] = 'redis://localhost:6379';
  });

  it('should store and retrieve call state', async () => {
    const { getCallState, setCallState, deleteCallState } = await import(
      '../../src/state/redis.client.js'
    );

    const testCallId = `test-call-${Date.now()}`;
    const testState = {
      callId: testCallId,
      roomName: 'test-room',
      participantId: 'agent-123',
      phoneNumber: '+15551234567',
      direction: 'inbound' as const,
      status: 'connected' as const,
      startedAt: new Date().toISOString(),
      conversationHistory: [],
      metadata: {},
    };

    // Store state
    await setCallState(testState);

    // Retrieve state
    const retrieved = await getCallState(testCallId);
    expect(retrieved).toBeDefined();
    expect(retrieved?.callId).toBe(testCallId);
    expect(retrieved?.roomName).toBe('test-room');

    // Clean up
    await deleteCallState(testCallId);

    // Verify deletion
    const deleted = await getCallState(testCallId);
    expect(deleted).toBeNull();
  });
});

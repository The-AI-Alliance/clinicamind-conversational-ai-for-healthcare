import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateRoomName, generateAccessToken } from '../../src/livekit/room-manager.js';

vi.mock('../../src/config/config.js', () => ({
  getConfig: () => ({
    livekit: {
      url: 'ws://localhost:7880',
      apiKey: 'devkey',
      apiSecret: 'devsecret',
      sip: {},
    },
  }),
}));

describe('Room Manager', () => {
  describe('generateRoomName', () => {
    it('should generate a room name with default prefix', () => {
      const name = generateRoomName();

      expect(name).toMatch(/^call-[a-z0-9]+-[a-z0-9]+$/);
    });

    it('should generate a room name with custom prefix', () => {
      const name = generateRoomName('voice');

      expect(name).toMatch(/^voice-[a-z0-9]+-[a-z0-9]+$/);
    });

    it('should generate unique room names', () => {
      const names = new Set<string>();

      for (let i = 0; i < 100; i++) {
        names.add(generateRoomName());
      }

      expect(names.size).toBe(100);
    });
  });

  describe('generateAccessToken', () => {
    it('should generate a valid JWT token', async () => {
      const token = await generateAccessToken({
        roomName: 'test-room',
        participantIdentity: 'user-123',
      });

      expect(token).toBeDefined();
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3);
    });

    it('should generate token with custom ttl', async () => {
      const token = await generateAccessToken({
        roomName: 'test-room',
        participantIdentity: 'user-123',
        ttl: 7200,
      });

      expect(token).toBeDefined();
    });
  });
});

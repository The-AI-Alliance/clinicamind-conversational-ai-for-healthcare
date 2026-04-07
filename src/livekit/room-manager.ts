import {
  AccessToken,
  RoomServiceClient,
  VideoGrant,
} from 'livekit-server-sdk';
import type { Room, ParticipantInfo } from 'livekit-server-sdk';
import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'room-manager' });

let roomService: RoomServiceClient | null = null;

export function getRoomService(): RoomServiceClient {
  if (roomService) {
    return roomService;
  }

  const config = getConfig();
  roomService = new RoomServiceClient(
    config.livekit.url.replace('ws://', 'http://').replace('wss://', 'https://'),
    config.livekit.apiKey,
    config.livekit.apiSecret
  );

  return roomService;
}

export interface CreateRoomOptions {
  name: string;
  emptyTimeout?: number;
  maxParticipants?: number;
  metadata?: string;
}

export async function createRoom(options: CreateRoomOptions): Promise<Room> {
  const service = getRoomService();

  logger.info({ roomName: options.name }, 'Creating room');

  const room = await service.createRoom({
    name: options.name,
    emptyTimeout: options.emptyTimeout ?? 300,
    maxParticipants: options.maxParticipants ?? 10,
    metadata: options.metadata,
  });

  logger.info({ roomName: options.name, roomSid: room.sid }, 'Room created');

  return room;
}

export async function deleteRoom(roomName: string): Promise<void> {
  const service = getRoomService();

  logger.info({ roomName }, 'Deleting room');

  await service.deleteRoom(roomName);

  logger.info({ roomName }, 'Room deleted');
}

export async function listRooms(): Promise<Room[]> {
  const service = getRoomService();
  return service.listRooms();
}

export async function getRoom(roomName: string): Promise<Room | null> {
  const rooms = await listRooms();
  return rooms.find((r) => r.name === roomName) ?? null;
}

export async function listParticipants(roomName: string): Promise<ParticipantInfo[]> {
  const service = getRoomService();
  return service.listParticipants(roomName);
}

export async function removeParticipant(
  roomName: string,
  participantId: string
): Promise<void> {
  const service = getRoomService();

  logger.info({ roomName, participantId }, 'Removing participant');

  await service.removeParticipant(roomName, participantId);

  logger.info({ roomName, participantId }, 'Participant removed');
}

export async function updateRoomMetadata(
  roomName: string,
  metadata: string
): Promise<void> {
  const service = getRoomService();
  await service.updateRoomMetadata(roomName, metadata);
}

export interface TokenOptions {
  roomName: string;
  participantIdentity: string;
  participantName?: string;
  metadata?: string;
  grants?: Partial<VideoGrant>;
  ttl?: number;
}

export async function generateAccessToken(options: TokenOptions): Promise<string> {
  const config = getConfig();

  const token = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
    identity: options.participantIdentity,
    name: options.participantName,
    metadata: options.metadata,
    ttl: options.ttl ?? 3600,
  });

  const grant: VideoGrant = {
    roomJoin: true,
    room: options.roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    ...options.grants,
  };

  token.addGrant(grant);

  return await token.toJwt();
}

export interface AgentTokenOptions {
  roomName: string;
  agentId: string;
  agentName?: string;
  metadata?: Record<string, unknown>;
}

export async function generateAgentToken(options: AgentTokenOptions): Promise<string> {
  return generateAccessToken({
    roomName: options.roomName,
    participantIdentity: options.agentId,
    participantName: options.agentName ?? 'Voice Agent',
    metadata: options.metadata ? JSON.stringify(options.metadata) : undefined,
    grants: {
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  });
}

export function generateRoomName(prefix = 'call'): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `${prefix}-${timestamp}-${random}`;
}

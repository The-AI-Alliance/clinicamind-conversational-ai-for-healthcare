import { SipClient } from 'livekit-server-sdk';
import { SIPTransport } from '@livekit/protocol';
import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'sip-bridge' });

let sipClient: SipClient | null = null;

export function getSipClient(): SipClient {
  if (sipClient) {
    return sipClient;
  }

  const config = getConfig();
  sipClient = new SipClient(
    config.livekit.url.replace('ws://', 'http://').replace('wss://', 'https://'),
    config.livekit.apiKey,
    config.livekit.apiSecret
  );

  return sipClient;
}

export interface SipTrunkConfig {
  name: string;
  numbers: string[];
  address?: string;
  transport?: 'udp' | 'tcp' | 'tls';
  username?: string;
  password?: string;
  krispEnabled?: boolean;  // Enable Krisp noise cancellation for telephony
}

export interface SipTrunkInfo {
  sipTrunkId: string;
  name: string;
  numbers: string[];
}

export interface DispatchRuleConfig {
  name: string;
  trunkIds: string[];
  roomPrefix?: string;
  roomName?: string;
  hidePhoneNumber?: boolean;
  metadata?: string;
}

export interface DispatchRuleInfo {
  sipDispatchRuleId: string;
  name: string;
  trunkIds: string[];
}

export async function createInboundTrunk(config: SipTrunkConfig): Promise<SipTrunkInfo> {
  const client = getSipClient();

  logger.info({ name: config.name, numbers: config.numbers }, 'Creating inbound SIP trunk');

  const trunk = await client.createSipInboundTrunk(
    config.name,
    config.numbers,
    {
      metadata: config.name,
      authUsername: config.username,
      authPassword: config.password,
      krispEnabled: config.krispEnabled ?? true,  // Enable Krisp by default for telephony
    }
  );

  logger.info({ trunkId: trunk.sipTrunkId, name: trunk.name }, 'Inbound SIP trunk created');

  return {
    sipTrunkId: trunk.sipTrunkId,
    name: trunk.name ?? config.name,
    numbers: config.numbers,
  };
}

export async function createOutboundTrunk(config: SipTrunkConfig): Promise<SipTrunkInfo> {
  const client = getSipClient();

  logger.info({ name: config.name, address: config.address }, 'Creating outbound SIP trunk');

  const transportMap: Record<string, SIPTransport> = {
    udp: SIPTransport.SIP_TRANSPORT_UDP,
    tcp: SIPTransport.SIP_TRANSPORT_TCP,
    tls: SIPTransport.SIP_TRANSPORT_TLS,
  };

  const trunk = await client.createSipOutboundTrunk(
    config.name,
    config.address!,
    config.numbers,
    {
      transport: transportMap[config.transport ?? 'udp'] ?? SIPTransport.SIP_TRANSPORT_UDP,
      authUsername: config.username,
      authPassword: config.password,
    }
  );

  logger.info({ trunkId: trunk.sipTrunkId, name: trunk.name }, 'Outbound SIP trunk created');

  return {
    sipTrunkId: trunk.sipTrunkId,
    name: trunk.name ?? config.name,
    numbers: config.numbers,
  };
}

export async function listSipTrunks(): Promise<SipTrunkInfo[]> {
  const client = getSipClient();
  const trunks = await client.listSipTrunk();
  return trunks.map((t) => ({
    sipTrunkId: t.sipTrunkId,
    name: t.name ?? '',
    numbers: [],
  }));
}

export async function deleteSipTrunk(trunkId: string): Promise<void> {
  const client = getSipClient();

  logger.info({ trunkId }, 'Deleting SIP trunk');

  await client.deleteSipTrunk(trunkId);

  logger.info({ trunkId }, 'SIP trunk deleted');
}

export async function createDispatchRule(config: DispatchRuleConfig): Promise<DispatchRuleInfo> {
  const client = getSipClient();

  logger.info({ name: config.name, trunkIds: config.trunkIds }, 'Creating dispatch rule');

  const rule = config.roomPrefix
    ? { type: 'individual' as const, roomPrefix: config.roomPrefix }
    : { type: 'direct' as const, roomName: config.roomName ?? 'default' };

  const dispatchRule = await client.createSipDispatchRule(rule, {
    name: config.name,
    trunkIds: config.trunkIds,
    hidePhoneNumber: config.hidePhoneNumber ?? false,
    metadata: config.metadata,
  });

  logger.info(
    { ruleId: dispatchRule.sipDispatchRuleId, name: dispatchRule.name },
    'Dispatch rule created'
  );

  return {
    sipDispatchRuleId: dispatchRule.sipDispatchRuleId,
    name: dispatchRule.name ?? config.name,
    trunkIds: config.trunkIds,
  };
}

export async function listDispatchRules(): Promise<DispatchRuleInfo[]> {
  const client = getSipClient();
  const rules = await client.listSipDispatchRule();
  return rules.map((r) => ({
    sipDispatchRuleId: r.sipDispatchRuleId,
    name: r.name ?? '',
    trunkIds: r.trunkIds,
  }));
}

export async function deleteDispatchRule(ruleId: string): Promise<void> {
  const client = getSipClient();

  logger.info({ ruleId }, 'Deleting dispatch rule');

  await client.deleteSipDispatchRule(ruleId);

  logger.info({ ruleId }, 'Dispatch rule deleted');
}

export interface SipParticipantConfig {
  roomName: string;
  sipTrunkId: string;
  sipCallTo: string;
  sipNumber?: string;
  participantIdentity?: string;
  participantName?: string;
  playDialtone?: boolean;
  krispEnabled?: boolean;  // Enable Krisp noise cancellation for this call
}

export async function createSipParticipant(config: SipParticipantConfig): Promise<{
  participantId: string;
  sipCallId: string;
}> {
  const client = getSipClient();

  logger.info(
    { roomName: config.roomName, sipCallTo: config.sipCallTo },
    'Creating SIP participant'
  );

  const participant = await client.createSipParticipant(
    config.sipTrunkId,
    config.sipCallTo,
    config.roomName,
    {
      participantIdentity: config.participantIdentity,
      participantName: config.participantName,
      playDialtone: config.playDialtone,
      krispEnabled: config.krispEnabled ?? true,  // Enable Krisp by default
    }
  );

  logger.info(
    {
      participantId: participant.participantIdentity,
      sipCallId: participant.sipCallId,
    },
    'SIP participant created'
  );

  return {
    participantId: participant.participantIdentity,
    sipCallId: participant.sipCallId ?? '',
  };
}

export async function setupTwilioSipIntegration(
  twilioSipDomain: string,
  phoneNumbers: string[]
): Promise<{
  inboundTrunk: SipTrunkInfo;
  outboundTrunk: SipTrunkInfo;
  dispatchRule: DispatchRuleInfo;
}> {
  logger.info({ twilioSipDomain, phoneNumbers }, 'Setting up Twilio SIP integration');

  const inboundTrunk = await createInboundTrunk({
    name: 'twilio-inbound',
    numbers: phoneNumbers,
    address: twilioSipDomain,
  });

  const outboundTrunk = await createOutboundTrunk({
    name: 'twilio-outbound',
    numbers: phoneNumbers,
    address: twilioSipDomain,
    transport: 'tls',
  });

  const dispatchRule = await createDispatchRule({
    name: 'twilio-dispatch',
    trunkIds: [inboundTrunk.sipTrunkId],
    roomPrefix: 'inbound-',
    hidePhoneNumber: false,
  });

  logger.info(
    {
      inboundTrunkId: inboundTrunk.sipTrunkId,
      outboundTrunkId: outboundTrunk.sipTrunkId,
      dispatchRuleId: dispatchRule.sipDispatchRuleId,
    },
    'Twilio SIP integration setup complete'
  );

  return {
    inboundTrunk,
    outboundTrunk,
    dispatchRule,
  };
}

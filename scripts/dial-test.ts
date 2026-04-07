#!/usr/bin/env tsx
/**
 * Dial a test number to test the voice agent
 */

import 'dotenv/config';
import { loadConfig } from '../src/config/config.js';
import { getSipClient, listSipTrunks, createSipParticipant } from '../src/livekit/sip-bridge.js';

loadConfig();

async function main() {
  const testNumber = process.argv[2] || process.env.TEST_PHONE_NUMBER;

  if (!testNumber) {
    console.error('Usage: pnpm dial <phone_number>');
    console.error('Or set TEST_PHONE_NUMBER in .env');
    process.exit(1);
  }

  console.log('Listing SIP trunks...');
  const trunks = await listSipTrunks();
  console.log('Available trunks:', trunks);

  // Find outbound trunk
  const outboundTrunk = trunks.find(t => t.name.includes('outbound'));
  if (!outboundTrunk) {
    console.error('No outbound SIP trunk found. Run pnpm setup:sip first.');
    process.exit(1);
  }

  console.log(`Using trunk: ${outboundTrunk.name} (${outboundTrunk.sipTrunkId})`);

  // Create a room for the call
  const roomName = `outbound-test-${Date.now()}`;

  console.log(`Dialing ${testNumber}...`);

  try {
    const result = await createSipParticipant({
      roomName,
      sipTrunkId: outboundTrunk.sipTrunkId,
      sipCallTo: testNumber,
      participantIdentity: `caller-${Date.now()}`,
      participantName: 'Test Caller',
      playDialtone: true,
      krispEnabled: true,
    });

    console.log('Call initiated!');
    console.log('  Room:', roomName);
    console.log('  Participant ID:', result.participantId);
    console.log('  SIP Call ID:', result.sipCallId);
  } catch (error) {
    console.error('Failed to dial:', error);
    process.exit(1);
  }
}

main();

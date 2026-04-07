#!/usr/bin/env npx tsx
/**
 * Ensure SIP Configuration
 *
 * Checks if SIP trunks and dispatch rules are configured.
 * If not, creates them automatically.
 *
 * Run this:
 * - On agent startup
 * - After EC2 reboot
 * - As a periodic health check
 *
 * Usage:
 *   npx tsx scripts/ensure-sip-config.ts
 *   LIVEKIT_URL=ws://localhost:7880 npx tsx scripts/ensure-sip-config.ts
 */

import { SipClient, type SipDispatchRuleIndividual } from 'livekit-server-sdk';

// Configuration from environment or defaults
const livekitUrl = process.env.LIVEKIT_URL || 'ws://54.198.5.168:7880';
const apiKey = process.env.LIVEKIT_API_KEY || 'devkey';
const apiSecret = process.env.LIVEKIT_API_SECRET || 'secret-that-is-at-least-32-characters-long';
const phoneNumber = process.env.SIP_PHONE_NUMBER || '+14154294420';

async function main() {
  console.log(`[SIP Config] Checking LiveKit at ${livekitUrl}...`);

  const client = new SipClient(livekitUrl, apiKey, apiSecret);

  // Check existing configuration
  const existingTrunks = await client.listSipInboundTrunk();
  const existingRules = await client.listSipDispatchRule();

  console.log(`[SIP Config] Found ${existingTrunks.length} trunk(s), ${existingRules.length} rule(s)`);

  // If we have both, we're good
  if (existingTrunks.length > 0 && existingRules.length > 0) {
    console.log('[SIP Config] Configuration OK');
    console.log(`  Trunk: ${existingTrunks[0].sipTrunkId}`);
    console.log(`  Rule: ${existingRules[0].sipDispatchRuleId}`);
    return;
  }

  // Missing config - need to set up
  console.log('[SIP Config] Missing configuration, setting up...');

  // Clean up any partial config
  for (const trunk of existingTrunks) {
    console.log(`  Cleaning up trunk: ${trunk.sipTrunkId}`);
    await client.deleteSipTrunk(trunk.sipTrunkId);
  }
  for (const rule of existingRules) {
    console.log(`  Cleaning up rule: ${rule.sipDispatchRuleId}`);
    await client.deleteSipDispatchRule(rule.sipDispatchRuleId);
  }

  // Create inbound trunk
  console.log(`[SIP Config] Creating inbound trunk for ${phoneNumber}...`);
  const trunk = await client.createSipInboundTrunk(
    'Twilio Inbound',
    [phoneNumber],
    {
      metadata: 'twilio-inbound-noauth',
      krispEnabled: true,
    }
  );
  console.log(`  Created trunk: ${trunk.sipTrunkId}`);

  // Create dispatch rule
  console.log('[SIP Config] Creating dispatch rule...');
  const dispatchRule: SipDispatchRuleIndividual = {
    type: 'individual',
    roomPrefix: 'room-',
  };
  const rule = await client.createSipDispatchRule(dispatchRule, {
    name: 'Agent Dispatch',
    trunkIds: [trunk.sipTrunkId],
    hidePhoneNumber: false,
    roomConfig: {
      emptyTimeout: 300,
      maxParticipants: 10,
    },
  });
  console.log(`  Created rule: ${rule.sipDispatchRuleId}`);

  console.log('[SIP Config] Setup complete');
  console.log(`  Trunk ID: ${trunk.sipTrunkId}`);
  console.log(`  Rule ID: ${rule.sipDispatchRuleId}`);
}

main().catch((err) => {
  console.error('[SIP Config] ERROR:', err.message);
  process.exit(1);
});

import { SipClient, type SipDispatchRuleIndividual } from 'livekit-server-sdk';
import dotenv from 'dotenv';

dotenv.config();

const livekitUrl = process.argv[2] || process.env.LIVEKIT_URL || 'ws://localhost:7880';
const apiKey = process.env.LIVEKIT_API_KEY || 'devkey';
const apiSecret = process.env.LIVEKIT_API_SECRET || 'secret-that-is-at-least-32-characters-long';
const phoneNumber = process.argv[3] || '+14154294420';

async function main() {
  console.log(`Connecting to LiveKit at ${livekitUrl}...`);
  console.log(`Using API key: ${apiKey.substring(0, 4)}...`);
  const client = new SipClient(livekitUrl, apiKey, apiSecret);

  // Clean up existing trunks
  console.log('Cleaning up existing trunks...');
  const existingTrunks = await client.listSipInboundTrunk();
  for (const trunk of existingTrunks) {
    console.log(`  Deleting trunk: ${trunk.sipTrunkId}`);
    await client.deleteSipTrunk(trunk.sipTrunkId);
  }

  const existingRules = await client.listSipDispatchRule();
  for (const rule of existingRules) {
    console.log(`  Deleting rule: ${rule.sipDispatchRuleId}`);
    await client.deleteSipDispatchRule(rule.sipDispatchRuleId);
  }

  // Create inbound trunk WITHOUT authentication
  console.log(`\nCreating inbound SIP trunk for ${phoneNumber} (no auth)...`);
  const trunk = await client.createSipInboundTrunk(
    'Twilio Inbound',
    [phoneNumber],
    {
      metadata: 'twilio-inbound-noauth',
      // NO username/password = no auth required
      krispEnabled: true,
    }
  );
  console.log(`Created trunk: ${trunk.sipTrunkId}`);

  // Create dispatch rule for agent dispatch
  // SipDispatchRuleIndividual creates a unique room for each call
  console.log('Creating agent dispatch rule with unique rooms per call...');
  try {
    const dispatchRule: SipDispatchRuleIndividual = {
      type: 'individual',
      roomPrefix: 'room-',  // Creates rooms like room-1234567890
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
    console.log(`Created rule: ${rule.sipDispatchRuleId}`);
    console.log('Individual room dispatch enabled (unique room per call)');
  } catch (e: any) {
    console.error('Dispatch rule creation failed:', e.message);
    throw e;
  }

  console.log('\n=== Setup Complete ===');
  console.log(`Trunk ID: ${trunk.sipTrunkId}`);
  console.log(`Phone: ${phoneNumber}`);
  console.log(`Krisp: Enabled`);
  console.log(`Auth: Disabled (Twilio origination)`);
  console.log('\nUpdate .env:');
  console.log(`LIVEKIT_SIP_TRUNK_ID=${trunk.sipTrunkId}`);
}

main().catch(console.error);

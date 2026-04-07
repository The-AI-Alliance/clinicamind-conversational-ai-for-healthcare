import { SipClient } from 'livekit-server-sdk';

const livekitUrl = process.argv[2] || 'http://localhost:7880';

async function main() {
  console.log(`Connecting to LiveKit at ${livekitUrl}...`);
  const client = new SipClient(livekitUrl, 'devkey', 'devsecret');

  // Create inbound trunk WITHOUT authentication
  // Twilio SIP Trunking doesn't send digest auth with origination
  console.log('Creating inbound SIP trunk (no auth required)...');
  const trunk = await client.createSipInboundTrunk(
    'Twilio Inbound',
    ['+14154294420'],
    {
      metadata: 'twilio-inbound',
      // NO username/password = no auth required
      krispEnabled: true,
    }
  );

  console.log(`Created trunk: ${trunk.sipTrunkId}`);

  // Create dispatch rule
  console.log('Creating dispatch rule...');
  const rule = await client.createSipDispatchRule({
    name: 'Dispatch to Agent',
    trunkIds: [trunk.sipTrunkId],
    rule: {
      dispatchRuleIndividual: {
        roomPrefix: 'call-',
      },
    },
  });

  console.log(`Created rule: ${rule.sipDispatchRuleId}`);

  console.log('\nDone! Update .env with:');
  console.log(`LIVEKIT_SIP_TRUNK_ID=${trunk.sipTrunkId}`);
  console.log(`LIVEKIT_SIP_DISPATCH_RULE_ID=${rule.sipDispatchRuleId}`);
}

main().catch(console.error);

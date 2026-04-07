import { SipClient, AccessToken } from 'livekit-server-sdk';
import { SIPDispatchRuleIndividual } from '@livekit/protocol';

const livekitUrl = process.argv[2] || 'http://localhost:7880';
const trunkId = process.argv[3] || 'ST_HzMNSqpPTYAC';

async function main() {
  console.log(`Connecting to LiveKit at ${livekitUrl}...`);
  const client = new SipClient(livekitUrl, 'devkey', 'devsecret');

  // First, let's see what dispatch rules look like when listed
  const existingRules = await client.listSipDispatchRule();
  if (existingRules.length > 0) {
    console.log('Existing rule structure:', JSON.stringify(existingRules[0], null, 2));
  }

  console.log(`\nCreating dispatch rule for trunk ${trunkId}...`);

  // Create the dispatch rule using the correct structure
  const rule = new SIPDispatchRuleIndividual({ roomPrefix: 'call-' });

  try {
    const result = await client.createSipDispatchRule(
      'Agent Dispatch',
      rule,
      { trunkIds: [trunkId] }
    );
    console.log('Created rule:', result.sipDispatchRuleId);
  } catch (e: any) {
    console.error('Failed with SDK method, trying raw request...');

    // Try using the Twirp API directly
    const token = new AccessToken('devkey', 'devsecret', { identity: 'admin' });
    // Need all admin grants for SIP operations
    token.addGrant({
      admin: true,
      roomAdmin: true,
      roomCreate: true,
      // @ts-ignore - sipAdmin might not be in type definitions
      sipAdmin: true,
    });
    const jwt = await token.toJwt();

    const response = await fetch(`${livekitUrl}/twirp/livekit.SIP/CreateSIPDispatchRule`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        rule: {
          dispatchRuleIndividual: {
            roomPrefix: 'call-',
          },
        },
        trunkIds: [trunkId],
        name: 'Agent Dispatch',
      }),
    });

    const data = await response.json();
    console.log('Response:', JSON.stringify(data, null, 2));
  }
}

main().catch(console.error);

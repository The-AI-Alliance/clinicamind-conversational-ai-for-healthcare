import { SipClient } from 'livekit-server-sdk';

async function main() {
  const client = new SipClient('ws://54.198.5.168:7880', 'devkey', 'secret-that-is-at-least-32-characters-long');

  console.log('Checking SIP configuration...\n');

  const trunks = await client.listSipInboundTrunk();
  console.log('Inbound Trunks:', JSON.stringify(trunks, null, 2));

  const rules = await client.listSipDispatchRule();
  console.log('\nDispatch Rules:', JSON.stringify(rules, null, 2));
}

main().catch(console.error);

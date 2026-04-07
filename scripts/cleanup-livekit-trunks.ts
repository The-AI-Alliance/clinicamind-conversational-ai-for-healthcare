import { SipClient } from 'livekit-server-sdk';

const livekitUrl = process.argv[2] || 'http://localhost:7880';

async function main() {
  console.log(`Connecting to LiveKit at ${livekitUrl}...`);
  const client = new SipClient(livekitUrl, 'devkey', 'devsecret');

  console.log('Listing inbound SIP trunks...');
  const inboundTrunks = await client.listSipInboundTrunk();
  console.log(`Found ${inboundTrunks.length} inbound trunk(s)`);

  for (const trunk of inboundTrunks) {
    console.log(`  Deleting inbound trunk: ${trunk.sipTrunkId}`);
    await client.deleteSipTrunk(trunk.sipTrunkId);
  }

  console.log('Listing outbound SIP trunks...');
  const outboundTrunks = await client.listSipOutboundTrunk();
  console.log(`Found ${outboundTrunks.length} outbound trunk(s)`);

  for (const trunk of outboundTrunks) {
    console.log(`  Deleting outbound trunk: ${trunk.sipTrunkId}`);
    await client.deleteSipTrunk(trunk.sipTrunkId);
  }

  console.log('Cleanup complete!');
}

main().catch(console.error);

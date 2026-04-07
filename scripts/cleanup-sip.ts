#!/usr/bin/env tsx
/**
 * Cleanup Twilio SIP resources
 * Removes credential lists, SIP trunks, and SIP domains created by setup-sip.ts
 */

import 'dotenv/config';
import Twilio from 'twilio';

const client = Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

async function main() {
  console.log('Cleaning up Twilio SIP resources...\n');

  // FIRST: List and delete SIP domains (they reference credential lists)
  const domains = await client.sip.domains.list();
  console.log(`SIP Domains: ${domains.length}`);
  for (const domain of domains) {
    console.log(`  - ${domain.sid} ${domain.domainName}`);
    if (domain.friendlyName?.includes('ClinicaMind') || domain.domainName?.includes('clinicamind')) {
      // First remove credential mappings
      const mappings = await client.sip.domains(domain.sid).credentialListMappings.list();
      for (const mapping of mappings) {
        await client.sip.domains(domain.sid).credentialListMappings(mapping.sid).remove();
        console.log(`    Removed credential mapping: ${mapping.sid}`);
      }
      await client.sip.domains(domain.sid).remove();
      console.log(`    Deleted: ${domain.sid}`);
    }
  }

  // SECOND: List and delete SIP trunks
  const trunks = await client.trunking.v1.trunks.list();
  console.log(`\nSIP Trunks: ${trunks.length}`);
  for (const trunk of trunks) {
    console.log(`  - ${trunk.sid} ${trunk.friendlyName}`);
    if (trunk.friendlyName?.includes('LiveKit')) {
      // Remove phone numbers first
      const phones = await client.trunking.v1.trunks(trunk.sid).phoneNumbers.list();
      for (const phone of phones) {
        await client.trunking.v1.trunks(trunk.sid).phoneNumbers(phone.sid).remove();
        console.log(`    Removed phone: ${phone.sid}`);
      }
      await client.trunking.v1.trunks(trunk.sid).remove();
      console.log(`    Deleted: ${trunk.sid}`);
    }
  }

  // THIRD: List and delete credential lists (after domains are removed)
  const credLists = await client.sip.credentialLists.list();
  console.log(`\nCredential Lists: ${credLists.length}`);
  for (const cred of credLists) {
    console.log(`  - ${cred.sid} ${cred.friendlyName}`);
    if (cred.friendlyName?.includes('LiveKit')) {
      await client.sip.credentialLists(cred.sid).remove();
      console.log(`    Deleted: ${cred.sid}`);
    }
  }

  console.log('\nCleanup complete!');
}

main().catch(console.error);

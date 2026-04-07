#!/usr/bin/env tsx
/**
 * Twilio SIP + LiveKit Integration Setup
 *
 * This script configures Twilio to route calls through LiveKit's SIP bridge,
 * enabling Krisp noise cancellation for all calls.
 *
 * Architecture:
 *   Phone Call → Twilio → SIP Domain → LiveKit SIP Bridge → LiveKit Room → Agent (with Krisp)
 *
 * Usage:
 *   pnpm tsx scripts/setup-sip.ts
 *
 * Prerequisites:
 *   - LiveKit infrastructure running (docker-compose up -d)
 *   - Public IP or tunnel to LiveKit SIP port (5060)
 *   - Twilio account with phone number
 */

import 'dotenv/config';
import Twilio from 'twilio';
import { loadConfig, getConfig } from '../src/config/config.js';
import {
  createInboundTrunk,
  createDispatchRule,
  listSipTrunks,
  listDispatchRules,
} from '../src/livekit/sip-bridge.js';
import { createChildLogger } from '../src/observability/logger.js';

const logger = createChildLogger({ module: 'sip-setup' });

interface SetupResult {
  twilioSipDomain: string;
  twilioSipDomainSid: string;
  twilioCredentialListSid: string;
  livekitTrunkId: string;
  livekitDispatchRuleId: string;
}

async function main() {
  console.log(`
╔═══════════════════════════════════════════════════════════════════╗
║     Twilio SIP + LiveKit Integration Setup                        ║
║     Enables Krisp Noise Cancellation for Voice Calls              ║
╚═══════════════════════════════════════════════════════════════════╝
`);

  const livekitSipHostArg = process.argv[2];

  if (!livekitSipHostArg) {
    console.log(`
Usage: pnpm tsx scripts/setup-sip.ts <livekit-sip-host>

Arguments:
  <livekit-sip-host>  Public hostname/IP where LiveKit SIP is accessible
                      Examples:
                        - sip.yourdomain.com
                        - 123.45.67.89
                        - your-server.ngrok.io (if using ngrok TCP tunnel)

Prerequisites:
  1. LiveKit infrastructure running:
     docker-compose up -d

  2. LiveKit SIP port (5060) must be publicly accessible
     - For local dev, use ngrok TCP tunnel:
       ngrok tcp 5060
     - For production, open port 5060 UDP/TCP on your server

  3. Environment variables configured in .env:
     - TWILIO_ACCOUNT_SID
     - TWILIO_AUTH_TOKEN
     - TWILIO_PHONE_NUMBER
     - LIVEKIT_URL
     - LIVEKIT_API_KEY
     - LIVEKIT_API_SECRET

Architecture:
  ┌──────────┐    ┌─────────────┐    ┌─────────────┐    ┌─────────────┐
  │  Phone   │───▶│   Twilio    │───▶│  LiveKit    │───▶│   Agent     │
  │  Call    │    │ SIP Domain  │    │ SIP Bridge  │    │ + Krisp BVC │
  └──────────┘    └─────────────┘    └─────────────┘    └─────────────┘
`);
    process.exit(0);
  }

  // Parse the host argument - it may include a port (e.g., ngrok TCP: 0.tcp.us-cal-1.ngrok.io:17555)
  let livekitSipHost: string;
  let livekitSipPort: number;

  if (livekitSipHostArg.includes(':')) {
    const parts = livekitSipHostArg.split(':');
    livekitSipHost = parts[0];
    livekitSipPort = parseInt(parts[1], 10);
    if (isNaN(livekitSipPort)) {
      console.error('Invalid port in host argument:', livekitSipHostArg);
      process.exit(1);
    }
  } else {
    livekitSipHost = livekitSipHostArg;
    livekitSipPort = 5060; // Default SIP port
  }

  try {
    loadConfig();
    const config = getConfig();

    console.log('Configuration:');
    console.log(`  Twilio Account: ${config.twilio.accountSid}`);
    console.log(`  Twilio Phone: ${config.twilio.phoneNumber}`);
    console.log(`  LiveKit URL: ${config.livekit.url}`);
    console.log(`  LiveKit SIP Host: ${livekitSipHost}`);
    console.log(`  LiveKit SIP Port: ${livekitSipPort}`);
    console.log('');

    const twilioClient = Twilio(config.twilio.accountSid, config.twilio.authToken);

    // Step 1: Create Twilio SIP Domain
    console.log('Step 1: Creating Twilio SIP Domain...');
    const sipDomainName = `clinicamind-${Date.now()}`;
    const sipDomain = await twilioClient.sip.domains.create({
      domainName: `${sipDomainName}.sip.twilio.com`,
      friendlyName: 'ClinicaMind LiveKit SIP',
      voiceUrl: '', // Not needed for outbound-only
      voiceMethod: 'POST',
    });
    console.log(`  ✓ Created SIP Domain: ${sipDomain.domainName}`);
    console.log(`  ✓ SIP Domain SID: ${sipDomain.sid}`);

    // Step 2: Create SIP Credential List for authentication
    console.log('\nStep 2: Creating SIP Credentials...');
    const credentialList = await twilioClient.sip.credentialLists.create({
      friendlyName: 'LiveKit SIP Credentials',
    });

    // Generate random credentials
    const sipUsername = `livekit_${Date.now()}`;
    const sipPassword = generateSecurePassword();

    await twilioClient.sip
      .credentialLists(credentialList.sid)
      .credentials.create({
        username: sipUsername,
        password: sipPassword,
      });

    // Map credential list to domain
    await twilioClient.sip
      .domains(sipDomain.sid)
      .credentialListMappings.create({
        credentialListSid: credentialList.sid,
      });

    console.log(`  ✓ Created Credential List: ${credentialList.sid}`);
    console.log(`  ✓ SIP Username: ${sipUsername}`);
    console.log(`  ✓ SIP Password: ${sipPassword.substring(0, 4)}****`);

    // Step 3: Create Twilio SIP Trunk pointing to LiveKit
    console.log('\nStep 3: Creating Twilio SIP Trunk...');
    const sipTrunk = await twilioClient.trunking.v1.trunks.create({
      friendlyName: 'LiveKit SIP Trunk',
      disasterRecoveryUrl: '',
      disasterRecoveryMethod: 'POST',
      secure: false, // Use TLS in production
    });

    // Add origination URI (where Twilio sends calls)
    // Format: sip:host:port - Twilio requires valid SIP URI
    const sipOriginationUrl = `sip:${livekitSipHost}:${livekitSipPort}`;
    console.log(`  Configuring origination URL: ${sipOriginationUrl}`);

    await twilioClient.trunking.v1
      .trunks(sipTrunk.sid)
      .originationUrls.create({
        friendlyName: 'LiveKit SIP',
        sipUrl: sipOriginationUrl,
        priority: 1,
        weight: 100,
        enabled: true,
      });

    // Associate phone number with trunk
    const phoneNumbers = await twilioClient.incomingPhoneNumbers.list({
      phoneNumber: config.twilio.phoneNumber,
      limit: 1,
    });

    if (phoneNumbers.length === 0) {
      throw new Error(`Phone number ${config.twilio.phoneNumber} not found`);
    }

    await twilioClient.trunking.v1
      .trunks(sipTrunk.sid)
      .phoneNumbers.create({
        phoneNumberSid: phoneNumbers[0].sid,
      });

    console.log(`  ✓ Created SIP Trunk: ${sipTrunk.sid}`);
    console.log(`  ✓ Origination URL: ${sipOriginationUrl}`);
    console.log(`  ✓ Associated phone: ${config.twilio.phoneNumber}`);

    // Step 4: Create LiveKit Inbound Trunk with Krisp
    console.log('\nStep 4: Creating LiveKit Inbound SIP Trunk...');

    // Check existing trunks
    const existingTrunks = await listSipTrunks();
    console.log(`  Found ${existingTrunks.length} existing LiveKit trunk(s)`);

    const livekitTrunk = await createInboundTrunk({
      name: 'twilio-inbound',
      numbers: [config.twilio.phoneNumber],
      username: sipUsername,
      password: sipPassword,
      krispEnabled: true, // Enable Krisp noise cancellation
    });

    console.log(`  ✓ Created LiveKit Trunk: ${livekitTrunk.sipTrunkId}`);
    console.log(`  ✓ Krisp Enabled: true`);

    // Step 5: Create Dispatch Rule
    console.log('\nStep 5: Creating LiveKit Dispatch Rule...');

    const dispatchRule = await createDispatchRule({
      name: 'twilio-calls',
      trunkIds: [livekitTrunk.sipTrunkId],
      roomPrefix: 'call-',
      hidePhoneNumber: false,
      metadata: JSON.stringify({ source: 'twilio', krisp: true }),
    });

    console.log(`  ✓ Created Dispatch Rule: ${dispatchRule.sipDispatchRuleId}`);
    console.log(`  ✓ Room Prefix: call-`);

    // Summary
    console.log(`
╔═══════════════════════════════════════════════════════════════════╗
║                     Setup Complete!                                ║
╚═══════════════════════════════════════════════════════════════════╝

Twilio Configuration:
  SIP Domain: ${sipDomain.domainName}
  SIP Domain SID: ${sipDomain.sid}
  SIP Trunk SID: ${sipTrunk.sid}
  Credential List SID: ${credentialList.sid}

LiveKit Configuration:
  Inbound Trunk ID: ${livekitTrunk.sipTrunkId}
  Dispatch Rule ID: ${dispatchRule.sipDispatchRuleId}
  Krisp Enabled: Yes

Credentials (save these securely):
  SIP Username: ${sipUsername}
  SIP Password: ${sipPassword}

Next Steps:
  1. Start the LiveKit agent:
     pnpm agent:livekit:dev

  2. Call ${config.twilio.phoneNumber}
     - Call will route: Twilio → LiveKit SIP → Room → Agent (with Krisp)

  3. Monitor calls:
     pnpm tsx scripts/monitor.ts

Environment Variables to Add to .env:
  LIVEKIT_SIP_TRUNK_ID=${livekitTrunk.sipTrunkId}
  LIVEKIT_SIP_DISPATCH_RULE_ID=${dispatchRule.sipDispatchRuleId}
  TWILIO_SIP_DOMAIN_SID=${sipDomain.sid}
  TWILIO_SIP_TRUNK_SID=${sipTrunk.sid}
`);

    // Save to .env suggestions
    console.log('Add these to your .env file:');
    console.log('---');
    console.log(`LIVEKIT_SIP_TRUNK_ID=${livekitTrunk.sipTrunkId}`);
    console.log(`LIVEKIT_SIP_DISPATCH_RULE_ID=${dispatchRule.sipDispatchRuleId}`);
    console.log(`TWILIO_SIP_DOMAIN_SID=${sipDomain.sid}`);
    console.log(`TWILIO_SIP_TRUNK_SID=${sipTrunk.sid}`);
    console.log(`SIP_USERNAME=${sipUsername}`);
    console.log(`SIP_PASSWORD=${sipPassword}`);
    console.log('---');

  } catch (error) {
    console.error('\n❌ Setup failed:', (error as Error).message);
    logger.error({ error }, 'SIP setup failed');
    process.exit(1);
  }
}

function generateSecurePassword(length = 24): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return password;
}

main();

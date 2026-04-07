#!/usr/bin/env tsx
/**
 * Twilio Setup Script
 * Configures Twilio phone number webhooks to point to your server
 *
 * Usage: pnpm tsx scripts/setup-twilio.ts <your-public-url>
 * Example: pnpm tsx scripts/setup-twilio.ts https://abc123.ngrok.io
 */

import 'dotenv/config';
import Twilio from 'twilio';
import { loadConfig } from '../src/config/config.js';

async function main() {
  const publicUrl = process.argv[2];

  if (!publicUrl) {
    console.log(`
🔧 Twilio Setup for Conversational Voice Infrastructure
========================================================

Usage: pnpm tsx scripts/setup-twilio.ts <your-public-url>

Steps to set up:

1. Start ngrok to expose your local server:

   ngrok http 9090

2. Copy the HTTPS URL from ngrok (e.g., https://abc123.ngrok.io)

3. Run this script with your ngrok URL:

   pnpm tsx scripts/setup-twilio.ts https://abc123.ngrok.io

This will configure your Twilio phone number to send webhooks to:
  - Voice URL: <your-url>/voice/webhooks/twilio/inbound
  - Status Callback: <your-url>/voice/webhooks/twilio/status
`);
    process.exit(0);
  }

  try {
    const config = loadConfig();

    console.log('🔧 Configuring Twilio webhooks...\n');

    const client = Twilio(config.twilio.accountSid, config.twilio.authToken);

    // Get the phone number SID
    const phoneNumbers = await client.incomingPhoneNumbers.list({
      phoneNumber: config.twilio.phoneNumber,
      limit: 1,
    });

    if (phoneNumbers.length === 0) {
      console.error(`❌ Phone number ${config.twilio.phoneNumber} not found in your Twilio account`);
      process.exit(1);
    }

    const phoneNumber = phoneNumbers[0];
    console.log(`📞 Found phone number: ${phoneNumber.phoneNumber} (${phoneNumber.friendlyName})`);

    // Configure webhooks
    const voiceUrl = `${publicUrl}/voice/webhooks/twilio/inbound`;
    const statusCallback = `${publicUrl}/voice/webhooks/twilio/status`;

    console.log(`\nConfiguring webhooks:`);
    console.log(`  Voice URL: ${voiceUrl}`);
    console.log(`  Status Callback: ${statusCallback}`);

    await client.incomingPhoneNumbers(phoneNumber.sid).update({
      voiceUrl: voiceUrl,
      voiceMethod: 'POST',
      statusCallback: statusCallback,
      statusCallbackMethod: 'POST',
    });

    console.log(`\n✅ Twilio webhooks configured successfully!`);
    console.log(`\n📱 Call ${config.twilio.phoneNumber} to test the voice assistant.`);
    console.log(`\nMake sure your server is running: pnpm dev`);

    // Also show the current configuration
    console.log(`\n--- Current Configuration ---`);
    console.log(`Account SID: ${config.twilio.accountSid}`);
    console.log(`Phone Number: ${config.twilio.phoneNumber}`);
    console.log(`Server URL: ${publicUrl}`);

  } catch (error) {
    console.error('❌ Error:', (error as Error).message);
    process.exit(1);
  }
}

main();

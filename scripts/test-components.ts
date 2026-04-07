#!/usr/bin/env tsx
/**
 * Manual component testing script
 * Run with: pnpm tsx scripts/test-components.ts
 */

import 'dotenv/config';
import { loadConfig } from '../src/config/config.js';
import { createRoom, deleteRoom, generateAccessToken, generateRoomName } from '../src/livekit/room-manager.js';
import { getDeepgramProvider } from '../src/pipeline/stt/deepgram.provider.js';
import { getCartesiaProvider } from '../src/pipeline/tts/cartesia.provider.js';
import { isGroqHealthy } from '../src/agent/orchestration/groq.client.js';

async function testConfig() {
  console.log('\n=== Testing Configuration ===');
  try {
    const config = loadConfig();
    console.log('✅ Config loaded successfully');
    console.log(`   Environment: ${config.env}`);
    console.log(`   LiveKit URL: ${config.livekit.url}`);
    return true;
  } catch (error) {
    console.log('❌ Config failed:', (error as Error).message);
    return false;
  }
}

async function testLiveKit() {
  console.log('\n=== Testing LiveKit ===');
  try {
    const roomName = generateRoomName('test');
    console.log(`   Generated room name: ${roomName}`);

    // Generate a token
    const token = await generateAccessToken({
      roomName,
      participantIdentity: 'test-user',
    });
    console.log(`   Generated token: ${token.substring(0, 50)}...`);

    // Try to create a room (requires LiveKit server running)
    try {
      const room = await createRoom({ name: roomName, emptyTimeout: 60 });
      console.log(`✅ Created room: ${room.name}`);

      // Clean up
      await deleteRoom(roomName);
      console.log(`   Deleted room: ${roomName}`);
    } catch (e) {
      console.log('⚠️  Could not create room (LiveKit server may not be running)');
    }

    return true;
  } catch (error) {
    console.log('❌ LiveKit test failed:', (error as Error).message);
    return false;
  }
}

async function testDeepgram() {
  console.log('\n=== Testing Deepgram STT ===');
  try {
    const provider = getDeepgramProvider();
    const healthy = await provider.isHealthy();
    if (healthy) {
      console.log('✅ Deepgram is healthy');
    } else {
      console.log('❌ Deepgram health check failed');
    }
    return healthy;
  } catch (error) {
    console.log('❌ Deepgram test failed:', (error as Error).message);
    return false;
  }
}

async function testCartesia() {
  console.log('\n=== Testing Cartesia TTS ===');
  try {
    const provider = getCartesiaProvider();
    const healthy = await provider.isHealthy();
    if (healthy) {
      console.log('✅ Cartesia is healthy');

      // Test synthesis
      console.log('   Testing speech synthesis...');
      const audio = await provider.synthesize('Hello, this is a test.', {
        sampleRate: 16000,
      });
      console.log(`   Generated ${audio.length} bytes of audio`);
    } else {
      console.log('❌ Cartesia health check failed');
    }
    return healthy;
  } catch (error) {
    console.log('❌ Cartesia test failed:', (error as Error).message);
    return false;
  }
}

async function testGroq() {
  console.log('\n=== Testing Groq LLM ===');
  try {
    const healthy = await isGroqHealthy();
    if (healthy) {
      console.log('✅ Groq is healthy');
    } else {
      console.log('❌ Groq health check failed');
    }
    return healthy;
  } catch (error) {
    console.log('❌ Groq test failed:', (error as Error).message);
    return false;
  }
}

async function main() {
  console.log('🧪 Conversational Infrastructure Component Tests');
  console.log('================================================');

  const results: Record<string, boolean> = {};

  results['config'] = await testConfig();

  if (results['config']) {
    results['livekit'] = await testLiveKit();
    results['deepgram'] = await testDeepgram();
    results['cartesia'] = await testCartesia();
    results['groq'] = await testGroq();
  }

  console.log('\n=== Summary ===');
  for (const [name, passed] of Object.entries(results)) {
    console.log(`${passed ? '✅' : '❌'} ${name}`);
  }

  const allPassed = Object.values(results).every(Boolean);
  process.exit(allPassed ? 0 : 1);
}

main().catch(console.error);

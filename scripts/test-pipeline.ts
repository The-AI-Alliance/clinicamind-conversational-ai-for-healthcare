#!/usr/bin/env tsx
/**
 * Non-interactive test of the full STT → LLM → TTS pipeline
 */

import 'dotenv/config';
import { loadConfig } from '../src/config/config.js';
import { ConversationStateMachine } from '../src/agent/conversation-state.js';
import { generateQuickResponse } from '../src/agent/orchestration/groq.client.js';
import { getCartesiaProvider } from '../src/pipeline/tts/cartesia.provider.js';

// Voice-optimized system prompt
const VOICE_SYSTEM_PROMPT = `You are Alex, a friendly healthcare scheduling assistant on a PHONE CALL.

CRITICAL VOICE RULES:
1. Keep responses under 2 sentences - this is a phone call, not a chat
2. Be conversational and natural, like talking to a friend
3. Ask ONE question at a time
4. Never give medical advice
5. Help with: scheduling, rescheduling, canceling, or checking appointments

Be warm but brief.`;

async function testPipeline() {
  console.log('🧪 Voice Pipeline End-to-End Test');
  console.log('==================================\n');

  // Load config
  console.log('1️⃣  Loading configuration...');
  const config = loadConfig();
  console.log('   ✅ Config loaded\n');

  // Initialize components
  console.log('2️⃣  Initializing components...');
  const callId = 'test-' + Date.now();
  const roomName = 'test-room';
  const stateMachine = new ConversationStateMachine(callId, roomName, 'inbound');
  const ttsProvider = getCartesiaProvider();
  console.log('   ✅ Components initialized\n');

  // Test message (simulating STT output)
  const testMessage = "Hi, I'd like to schedule an appointment for next week";
  console.log('3️⃣  Simulating STT output:');
  console.log(`   "${testMessage}"\n`);

  // Add turn to state machine
  stateMachine.addTurn({
    role: 'user',
    content: testMessage,
    timestamp: new Date(),
  });

  // Generate LLM response
  console.log('4️⃣  Generating LLM response (Groq)...');
  const startTime = Date.now();

  const response = await generateQuickResponse(
    testMessage,
    stateMachine,
    VOICE_SYSTEM_PROMPT
  );

  // Collect response
  let fullResponse = '';
  let firstChunkTime: number | null = null;

  for await (const chunk of response.textStream) {
    if (firstChunkTime === null) {
      firstChunkTime = Date.now();
    }
    fullResponse += chunk;
  }

  const llmLatency = Date.now() - startTime;
  const ttfb = firstChunkTime ? firstChunkTime - startTime : 0;

  console.log(`   ✅ Response generated in ${llmLatency}ms (TTFB: ${ttfb}ms)`);
  console.log(`   Response: "${fullResponse.substring(0, 100)}${fullResponse.length > 100 ? '...' : ''}"\n`);

  // Synthesize TTS
  console.log('5️⃣  Synthesizing speech (Cartesia)...');
  const ttsStart = Date.now();
  const audio = await ttsProvider.synthesize(fullResponse, { sampleRate: 16000 });
  const ttsLatency = Date.now() - ttsStart;

  console.log(`   ✅ Audio generated in ${ttsLatency}ms`);
  console.log(`   Audio size: ${audio.length} bytes (${(audio.length / 16000 / 2).toFixed(1)}s at 16kHz)\n`);

  // Summary
  const totalLatency = llmLatency + ttsLatency;
  console.log('📊 Latency Summary:');
  console.log(`   LLM TTFB:     ${ttfb}ms`);
  console.log(`   LLM Total:    ${llmLatency}ms`);
  console.log(`   TTS:          ${ttsLatency}ms`);
  console.log(`   Total:        ${totalLatency}ms`);
  console.log(`   Target:       <900ms`);
  console.log(`   Status:       ${totalLatency < 900 ? '✅ PASS' : '⚠️  Above target'}\n`);

  console.log('✅ Pipeline test complete!');
}

testPipeline().catch((err) => {
  console.error('❌ Pipeline test failed:', err.message);
  process.exit(1);
});

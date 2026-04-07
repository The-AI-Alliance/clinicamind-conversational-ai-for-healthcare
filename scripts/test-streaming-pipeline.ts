#!/usr/bin/env tsx
/**
 * Test streaming pipeline: TTS starts as soon as first sentence completes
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

// Detect sentence boundaries
function extractCompleteSentences(buffer: string): { sentences: string[]; remaining: string } {
  const sentenceEnders = /([.!?])\s+/g;
  const sentences: string[] = [];
  let lastIndex = 0;
  let match;

  while ((match = sentenceEnders.exec(buffer)) !== null) {
    sentences.push(buffer.slice(lastIndex, match.index + 1).trim());
    lastIndex = match.index + match[0].length;
  }

  return {
    sentences,
    remaining: buffer.slice(lastIndex),
  };
}

async function testStreamingPipeline() {
  console.log('🚀 Streaming Voice Pipeline Test');
  console.log('=================================\n');
  console.log('This test synthesizes audio as sentences complete.\n');

  loadConfig();

  const callId = 'stream-test-' + Date.now();
  const roomName = 'test-room';
  const stateMachine = new ConversationStateMachine(callId, roomName, 'inbound');
  const ttsProvider = getCartesiaProvider();

  const testMessage = "Hi, I'd like to schedule an appointment for next week";
  console.log(`User: "${testMessage}"\n`);

  stateMachine.addTurn({
    role: 'user',
    content: testMessage,
    timestamp: new Date(),
  });

  const overallStart = Date.now();
  let firstTokenTime: number | null = null;
  let firstSentenceTime: number | null = null;
  let firstAudioTime: number | null = null;

  const response = await generateQuickResponse(
    testMessage,
    stateMachine,
    VOICE_SYSTEM_PROMPT
  );

  let buffer = '';
  let sentenceCount = 0;
  const audioChunks: Buffer[] = [];
  const ttsPromises: Promise<void>[] = [];

  console.log('📝 LLM streaming + TTS synthesis:\n');

  for await (const chunk of response.textStream) {
    if (firstTokenTime === null) {
      firstTokenTime = Date.now();
      console.log(`   ⚡ First token: ${firstTokenTime - overallStart}ms`);
    }

    buffer += chunk;

    // Check for complete sentences
    const { sentences, remaining } = extractCompleteSentences(buffer);
    buffer = remaining;

    for (const sentence of sentences) {
      sentenceCount++;
      const sentenceTime = Date.now();

      if (firstSentenceTime === null) {
        firstSentenceTime = sentenceTime;
        console.log(`   📝 First sentence complete: ${firstSentenceTime - overallStart}ms`);
        console.log(`      "${sentence.substring(0, 60)}${sentence.length > 60 ? '...' : ''}"`);

        // Only synthesize first sentence to avoid rate limits, measure TTFB
        const ttsPromise = (async () => {
          const audio = await ttsProvider.synthesize(sentence, { sampleRate: 16000 });
          if (firstAudioTime === null) {
            firstAudioTime = Date.now();
            console.log(`   🔊 First audio ready: ${firstAudioTime - overallStart}ms`);
          }
          audioChunks.push(audio);
        })();
        ttsPromises.push(ttsPromise);
      }
      // Skip TTS for subsequent sentences to avoid rate limits in test
    }
  }

  // Handle any remaining text
  if (buffer.trim()) {
    sentenceCount++;
    ttsPromises.push(
      ttsProvider.synthesize(buffer.trim(), { sampleRate: 16000 }).then(audio => {
        audioChunks.push(audio);
      })
    );
  }

  // Wait for all TTS to complete
  await Promise.all(ttsPromises);

  const totalTime = Date.now() - overallStart;
  const totalAudioBytes = audioChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const audioDuration = totalAudioBytes / 16000 / 2;

  console.log('\n📊 Streaming Latency Summary:');
  console.log(`   First token:     ${firstTokenTime! - overallStart}ms`);
  console.log(`   First sentence:  ${firstSentenceTime! - overallStart}ms`);
  console.log(`   First audio:     ${firstAudioTime! - overallStart}ms  ← Time to first playback`);
  console.log(`   Total time:      ${totalTime}ms`);
  console.log(`   Sentences:       ${sentenceCount}`);
  console.log(`   Audio duration:  ${audioDuration.toFixed(1)}s`);
  console.log('');
  console.log(`   🎯 Target: <900ms to first audio`);
  console.log(`   Status:   ${firstAudioTime! - overallStart < 900 ? '✅ PASS' : '⚠️  Close - optimize TTS'}`);
}

testStreamingPipeline().catch((err) => {
  console.error('❌ Test failed:', err.message);
  process.exit(1);
});

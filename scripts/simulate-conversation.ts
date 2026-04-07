#!/usr/bin/env tsx
/**
 * Simulates a conversation flow without requiring phone infrastructure
 * Run with: pnpm tsx scripts/simulate-conversation.ts
 */

import 'dotenv/config';
import { loadConfig } from '../src/config/config.js';
import { ConversationStateMachine } from '../src/agent/conversation-state.js';
import { generateQuickResponse } from '../src/agent/orchestration/groq.client.js';
import { getCartesiaProvider } from '../src/pipeline/tts/cartesia.provider.js';
import * as readline from 'readline';

// Voice-optimized system prompt
const VOICE_SYSTEM_PROMPT = `You are Alex, a friendly healthcare scheduling assistant on a PHONE CALL.

CRITICAL VOICE RULES:
1. Keep responses under 2 sentences - this is a phone call, not a chat
2. Be conversational and natural, like talking to a friend
3. Ask ONE question at a time
4. Never give medical advice
5. Help with: scheduling, rescheduling, canceling, or checking appointments

Be warm but brief.`;

const DEFAULT_GREETING = "Hello! Thank you for calling. This is Alex, your healthcare scheduling assistant. How may I help you today?";

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function prompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, resolve);
  });
}

async function main() {
  console.log('🏥 ClinicaMind Conversational AI Simulator');
  console.log('==========================================');
  console.log('Type your messages as if you were a patient calling in.');
  console.log('Type "quit" to exit.\n');

  try {
    loadConfig();
  } catch (error) {
    console.error('Failed to load config:', (error as Error).message);
    console.log('\nMake sure you have configured your .env file with API keys.');
    process.exit(1);
  }

  const callId = 'sim-' + Date.now();
  const roomName = 'simulation-room';
  const stateMachine = new ConversationStateMachine(callId, roomName, 'inbound');
  const ttsProvider = getCartesiaProvider();

  console.log('Agent: ' + DEFAULT_GREETING + '\n');

  while (true) {
    const userInput = await prompt('You: ');

    if (userInput.toLowerCase() === 'quit') {
      console.log('\nEnding conversation. Goodbye!');
      break;
    }

    if (!userInput.trim()) {
      continue;
    }

    try {
      // Add user turn to state machine
      stateMachine.addTurn({
        role: 'user',
        content: userInput,
        timestamp: new Date(),
      });

      // Generate response
      const response = await generateQuickResponse(
        userInput,
        stateMachine,
        VOICE_SYSTEM_PROMPT
      );

      // Collect the full response
      let fullResponse = '';
      process.stdout.write('Agent: ');

      for await (const chunk of response.textStream) {
        process.stdout.write(chunk);
        fullResponse += chunk;
      }
      console.log('\n');

      // Add assistant turn
      stateMachine.addTurn({
        role: 'assistant',
        content: fullResponse,
        timestamp: new Date(),
      });

      // Show conversation state
      const context = stateMachine.getContext();
      console.log(`[Phase: ${context.phase} | Patient verified: ${context.patient.verified}]\n`);

      // Optional: synthesize speech
      const synthesizeAudio = false; // Set to true to generate audio
      if (synthesizeAudio && fullResponse) {
        console.log('🔊 Synthesizing speech...');
        const audio = await ttsProvider.synthesize(fullResponse, { sampleRate: 16000 });
        console.log(`   Generated ${audio.length} bytes of audio\n`);
      }

    } catch (error) {
      console.error('Error generating response:', (error as Error).message);
    }
  }

  rl.close();
}

main().catch(console.error);

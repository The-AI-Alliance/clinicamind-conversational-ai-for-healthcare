/**
 * LiveKit Voice Agent with Krisp Noise Cancellation
 *
 * This agent connects to LiveKit rooms and processes voice conversations
 * using Deepgram STT, Groq/Claude LLM, and Cartesia TTS with Krisp
 * background voice cancellation for noise removal.
 */

import {
  type JobContext,
  type JobProcess,
  ServerOptions,
  cli,
  defineAgent,
  voice,
  llm,
} from '@livekit/agents';
import * as silero from '@livekit/agents-plugin-silero';
import { TelephonyBackgroundVoiceCancellation } from '@livekit/noise-cancellation-node';
import { AudioStream, Room } from '@livekit/rtc-node';
import { createChildLogger } from '../observability/logger.js';
import { getDeepgramProvider } from '../pipeline/stt/deepgram.provider.js';
import { getCartesiaProvider } from '../pipeline/tts/cartesia.provider.js';
import { ConversationStateMachine } from './conversation-state.js';
import { getConfig } from '../config/config.js';

const logger = createChildLogger({ module: 'livekit-voice-agent' });

// Voice-optimized system prompt
const VOICE_SYSTEM_PROMPT = `You are Alex, a friendly healthcare scheduling assistant on a PHONE CALL.

CRITICAL VOICE RULES:
1. Keep responses under 2 sentences - this is a phone call, not a chat
2. Be conversational and natural, like talking to a friend
3. Ask ONE question at a time
4. Never give medical advice
5. Help with: scheduling, rescheduling, canceling, or checking appointments

Be warm but brief.`;

/**
 * Healthcare scheduling assistant agent
 */
class HealthcareAssistant extends voice.Agent {
  private stateMachine: ConversationStateMachine;
  private callId: string;

  constructor(callId: string, roomName: string) {
    super({
      instructions: VOICE_SYSTEM_PROMPT,
    });
    this.callId = callId;
    this.stateMachine = new ConversationStateMachine(callId, roomName, 'inbound');
  }

  getStateMachine(): ConversationStateMachine {
    return this.stateMachine;
  }
}

/**
 * Custom STT adapter for Deepgram Nova-3 Medical
 */
class DeepgramSTTAdapter {
  private provider = getDeepgramProvider();

  async transcribe(audioStream: AudioStream): Promise<AsyncGenerator<string>> {
    // This is a simplified adapter - in production you'd implement
    // the full streaming interface
    const self = this;
    return (async function* () {
      // Placeholder for streaming transcription
      yield '';
    })();
  }
}

/**
 * Custom TTS adapter for Cartesia with WebSocket streaming
 */
class CartesiaTTSAdapter {
  private provider = getCartesiaProvider();

  async synthesize(text: string): Promise<Buffer> {
    return this.provider.synthesize(text, { sampleRate: 24000 });
  }

  async synthesizeStreaming(
    text: string,
    onChunk: (chunk: Buffer, isFirst: boolean) => void,
    onComplete: () => void
  ): Promise<void> {
    await this.provider.synthesizeStreaming(
      text,
      { sampleRate: 24000 },
      onChunk,
      onComplete
    );
  }
}

/**
 * Main agent definition
 */
export const healthcareVoiceAgent = defineAgent({
  // Prewarm: Load VAD model before accepting jobs
  prewarm: async (proc: JobProcess) => {
    logger.info('Prewarming voice agent - loading VAD model');
    proc.userData.vad = await silero.VAD.load();
    logger.info('VAD model loaded');
  },

  // Entry: Handle each incoming call
  entry: async (ctx: JobContext) => {
    const roomName = ctx.room.name ?? 'unknown-room';
    const callId = roomName.replace('inbound-', '').replace('outbound-', '') || 'unknown-call';

    logger.info({ roomName, callId }, 'Voice agent joining room');

    // Create the assistant
    const assistant = new HealthcareAssistant(callId, roomName);

    // Set up the voice agent session with Krisp noise cancellation
    const session = new voice.AgentSession({
      // Use Silero VAD for voice activity detection
      vad: ctx.proc.userData.vad as silero.VAD,

      // Voice options for turn-taking
      voiceOptions: {
        // Allow preemptive generation while monitoring for turn completion
        preemptiveGeneration: true,
      },
    });

    // Start the session with telephony-optimized noise cancellation
    await session.start({
      agent: assistant,
      room: ctx.room,
      inputOptions: {
        // Use telephony-optimized background voice cancellation
        // This removes background noise AND other speakers
        noiseCancellation: TelephonyBackgroundVoiceCancellation(),
      },
    });

    logger.info({ roomName, callId }, 'Voice agent session started with Krisp noise cancellation');

    // Connect to the room
    await ctx.connect();

    logger.info({ roomName, callId }, 'Voice agent connected to room');
  },
});

/**
 * Run the agent as a standalone process
 */
export function runVoiceAgent(): void {
  const config = getConfig();

  logger.info('Starting LiveKit voice agent');

  cli.runApp(
    new ServerOptions({
      agent: import.meta.url,
      host: '0.0.0.0',
      port: 8081,
      wsURL: config.livekit.url,
      apiKey: config.livekit.apiKey,
      apiSecret: config.livekit.apiSecret,
    })
  );
}

// Export for use as a module
export { HealthcareAssistant, DeepgramSTTAdapter, CartesiaTTSAdapter };

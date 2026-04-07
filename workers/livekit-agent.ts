#!/usr/bin/env tsx
/**
 * LiveKit Voice Agent Worker
 *
 * Runs the voice agent that connects to LiveKit rooms with Krisp
 * noise cancellation enabled for telephony calls.
 *
 * Usage:
 *   pnpm agent:livekit         # Production mode
 *   pnpm agent:livekit:dev     # Development mode with auto-reload
 *
 * LLM ADAPTER CONFIGURATION:
 * Set LLM_ADAPTER environment variable to switch orchestration backends:
 *   - 'groq' (default): Fast inference, no tool calling, uses phrase detection
 *   - 'mastra': Claude with full tool calling support
 *
 * If ANTHROPIC_API_KEY is set and LLM_ADAPTER is not specified, defaults to 'mastra'.
 *
 * KNOWN ISSUE - VAD Native Crash:
 * After calls complete, Silero VAD may crash with:
 *   "libc++abi: terminating due to uncaught exception of type
 *    std::__1::system_error: mutex lock failed: Invalid argument"
 *
 * This is a known issue with @livekit/agents-plugin-silero native bindings.
 * Workaround: Use PM2 for auto-restart on crash.
 *   pm2 start pnpm --name livekit-agent -- agent:livekit:dev
 *
 * Root cause likely in native module cleanup during process shutdown.
 * Tracking: Check @livekit/agents-plugin-silero for updates.
 */

import 'dotenv/config';

import {
  type JobContext,
  type JobProcess,
  ServerOptions,
  cli,
  defineAgent,
  voice,
  metrics,
  llm,
} from '@livekit/agents';
import { z } from 'zod';
import * as silero from '@livekit/agents-plugin-silero';
import * as deepgram from '@livekit/agents-plugin-deepgram';
import * as cartesia from '@livekit/agents-plugin-cartesia';
// Use official Rime plugin (non-streaming, higher latency but stable)
import * as rime from '@livekit/agents-plugin-rime';
import * as openai from '@livekit/agents-plugin-openai';
// LiveKit turn detector for context-aware turn detection
import * as livekit from '@livekit/agents-plugin-livekit';
// Langfuse for AI observability (via LiveKit's native OpenTelemetry)
import { initLangfuse, setLangfuseSession, flushLangfuse } from '../src/observability/langfuse.js';
// Set OpenBLAS environment variables before importing Krisp
// This helps avoid CPU detection issues on EC2/AMD instances
if (!process.env.OPENBLAS_NUM_THREADS) {
  process.env.OPENBLAS_NUM_THREADS = '1';
}
if (!process.env.OPENBLAS_CORETYPE) {
  // Use conservative CPU type to avoid detection failures
  process.env.OPENBLAS_CORETYPE = 'Haswell';
}

import { TelephonyBackgroundVoiceCancellation } from '@livekit/noise-cancellation-node';

// Validate Krisp noise cancellation at module load time
let krispOptions: ReturnType<typeof TelephonyBackgroundVoiceCancellation> | null = null;
let krispLoadError: string | null = null;

try {
  krispOptions = TelephonyBackgroundVoiceCancellation();
  console.log('[Krisp] TelephonyBackgroundVoiceCancellation loaded successfully');
  console.log('[Krisp] Model path:', krispOptions?.options?.modelPath);
  console.log('[Krisp] Module ID:', krispOptions?.moduleId);
} catch (error) {
  krispLoadError = error instanceof Error ? error.message : String(error);
  console.error('[Krisp] Failed to load TelephonyBackgroundVoiceCancellation:', krispLoadError);
}
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';
import { loadConfig, getConfig } from '../src/config/config.js';

// Create require for ES modules to load package.json
const require = createRequire(import.meta.url);
// Try both paths - ../package.json for source, ../../package.json for dist
let packageJson: { version: string };
try {
  packageJson = require('../package.json');
} catch {
  packageJson = require('../../package.json');
}
import { createChildLogger } from '../src/observability/logger.js';
import { alertCallFailure, alertHighLatency, alertAgentStartup } from '../src/observability/alerts.js';
import { ConversationStateMachine, type ConversationPhase } from '../src/agent/conversation-state.js';
import { LUNA_SYSTEM_PROMPT } from '../src/agent/prompts/luna-prompt.js';
import {
  DEFAULT_APPOINTMENT_VARIABLES,
  substituteVariables,
  type AppointmentVariables,
} from '../src/config/appointment-defaults.js';
import { endCallTool } from '../src/agent/tools/end-call.tool.js';
import { getBackendClient } from '../src/ehr/backend-client.js';
import {
  getConfiguredAdapterType,
  type LLMAdapterType,
} from '../src/agent/orchestration/llm-adapter.factory.js';
import {
  getRedisClient,
  setCallState,
  updateCallState,
  deleteCallState,
  getCallState,
  mapRoomToCall,
  type CallState,
  type CallSpeakerInfo,
  type CallConfiguration,
} from '../src/state/redis.client.js';
import { startRecording, stopRecording, type RecordingInfo } from '../src/recording/recorder.js';
import { persistCall } from '../src/db/call.service.js';
import { getStorageService } from '../src/recording/storage.service.js';
import { TranscriptValidator } from '../src/agent/turn-detection/transcript-validator.js';
import { HesitationDetector } from '../src/agent/turn-detection/hesitation-detector.js';
import { loadConversationPreferences, calculateInitialSettings, type AdaptiveCallSettings } from '../src/agent/adaptive-settings.js';
import { updateSpeakerPreferences, collectCallMetrics } from '../src/agent/preference-learner.js';
import { processPostCallDiarization } from '../src/services/post-call-diarization.service.js';

// Load configuration
loadConfig();
const config = getConfig();

const logger = createChildLogger({ module: 'livekit-agent-worker' });

// ============================================================================
// Turn Detection Configuration
// ============================================================================
// Configurable via environment variables for easy tuning in production

const TURN_DETECTION_CONFIG = {
  // End-of-turn confidence threshold (0.3-0.9)
  // Lower = faster but more premature, Higher = slower but more complete
  // Deepgram healthcare recommendation: 0.6-0.8
  // Increased to 0.75 to reduce premature responses for hesitant speakers
  eotThreshold: parseFloat(process.env.EOT_THRESHOLD || '0.75'),

  // Max wait after speech before forcing turn end (ms)
  // Shorter for younger/confident speakers, longer for elderly/hesitant
  // Deepgram healthcare recommendation: 4000-6000ms
  // Increased to 5000ms for healthcare callers who may pause to think
  eotTimeoutMs: parseInt(process.env.EOT_TIMEOUT_MS || '5000', 10),

  // VAD silence duration before considering speech ended (seconds)
  // Increased to 1.0s to allow for mid-sentence pauses and thinking
  minSilenceDuration: parseFloat(process.env.MIN_SILENCE_DURATION || '1.0'),

  // Minimum endpointing delay when turn detector is confident (seconds)
  // Increased to 1.0s to prevent jumping in during brief pauses
  minEndpointingDelay: parseFloat(process.env.MIN_ENDPOINTING_DELAY || '1.0'),

  // Maximum endpointing delay when user may continue (seconds)
  // Increased to 5.0s for users who say "let me think" or pause to check calendars
  maxEndpointingDelay: parseFloat(process.env.MAX_ENDPOINTING_DELAY || '5.0'),

  // Enable LiveKit turn detector model (vs STT-based)
  useLiveKitTurnDetector: process.env.USE_LIVEKIT_TURN_DETECTOR !== 'false',
};

// Track active call count for supervisor heartbeat
let activeCallCount = 0;

// Determine which adapter to use
const llmAdapterType = getConfiguredAdapterType();
logger.info({ llmAdapterType }, 'LLM adapter type configured');

// Goodbye phrases for call termination detection (used when tool calling unavailable)
const GOODBYE_PHRASES = [
  'have a great day, goodbye',
  'have a great morning, goodbye',
  'have a great afternoon, goodbye',
  'have a great evening, goodbye',
  'have a nice day',
  'thank you for your time',
  'see you soon',
  'take care, goodbye',
  'bye for now',
];

/**
 * Clean text before sending to TTS - removes any function call syntax
 * that the LLM might accidentally output in its response
 */
function cleanTextForTTS(text: string): string {
  let cleaned = text;

  // Remove XML-style tags: <silence>, <thinking>, <function>, etc.
  cleaned = cleaned.replace(/<[^>]+>/gi, '');

  // Remove JSON-style function calls: {"function": ...} or {"name": "end_call"...}
  // Also catch incomplete JSON that might be streamed in chunks
  cleaned = cleaned.replace(/\{[^}]*"(?:function|name|reason|summary)"[^}]*\}?/gi, '');

  // Remove partial JSON starting with {"name" (may not have closing brace)
  cleaned = cleaned.replace(/\{\s*"name"\s*:\s*"[^"]*"[^}]*/gi, '');

  // Remove standalone function references: function=end_call, end_call(), etc.
  cleaned = cleaned.replace(/\bfunction\s*[=:]\s*\w+/gi, '');
  cleaned = cleaned.replace(/\bend_call\s*\([^)]*\)/gi, '');

  // Remove any "name": or "end_call" that might appear in text
  cleaned = cleaned.replace(/"name"\s*:\s*"end_call"/gi, '');
  cleaned = cleaned.replace(/\bname\s*end[_\s]?call\b/gi, '');

  // Remove meta-commentary phrases the model might output
  cleaned = cleaned.replace(/\b(?:the call has been|call ended|successfully ended|waiting for|ignoring)\b[^.!?]*/gi, '');

  // Remove parenthetical stage directions and system notes
  // e.g., "(system adjusts pace automatically)", "(speaking slowly and clearly)", "(pause for clarity)"
  cleaned = cleaned.replace(/\s*\([^)]*(?:system|automatically|speaking|slowly|clearly|pause|adjust|pace)[^)]*\)\s*/gi, ' ');

  // Remove any remaining JSON-like structures with quotes
  cleaned = cleaned.replace(/\{[^}]*"[^"]*"[^}]*\}/g, '');

  // Remove thinking/reasoning markers
  cleaned = cleaned.replace(/\*\*?[^*]+\*\*?/g, ''); // Remove **bold** or *italic* markers
  cleaned = cleaned.replace(/\[\/?(?:thinking|silence|pause|wait)\]/gi, '');

  // Remove transcript-style annotations like [User: "..."] or [Speaker: "..."]
  cleaned = cleaned.replace(/\[(?:User|Speaker|Caller|Patient|Agent):\s*"[^"]*"\]/gi, '');
  cleaned = cleaned.replace(/\[(?:User|Speaker|Caller|Patient|Agent)\s+said[^\]]*\]/gi, '');

  // Clean up any resulting double spaces or trailing punctuation issues
  cleaned = cleaned.replace(/\s{2,}/g, ' ').trim();

  // If we removed something, log it
  if (cleaned !== text) {
    logger.warn({ original: text.substring(0, 100), cleaned: cleaned.substring(0, 100) },
      'Stripped unwanted text from TTS output');
  }

  return cleaned;
}

/**
 * State for dynamic TTS speed adjustment
 * Speed set from learned preferences and explicit user requests
 */
interface TTSSpeedState {
  currentSpeed: number;
  forcedSpeedMultiplier: number | null; // Override from explicit user request
}

/**
 * TTS provider type for type safety
 */
type TTSInstance = cartesia.TTS | rime.TTS;

/**
 * Get the current effective TTS speed from state and apply it via updateOptions.
 * Always sets speed so that transitions (e.g. 0.7 → 1.0) are properly applied.
 */
function applyTTSSpeed(
  tts: { updateOptions: (opts: never) => void },
  speedState: TTSSpeedState,
  speedKey: string,
): number {
  const effectiveSpeed = speedState.forcedSpeedMultiplier ?? speedState.currentSpeed;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (tts.updateOptions as (opts: Record<string, unknown>) => void)({ [speedKey]: effectiveSpeed });
  return effectiveSpeed;
}

/**
 * Create a Cartesia TTS instance with dynamic speed support
 */
function createCartesiaTTS(speedState: TTSSpeedState): cartesia.TTS {
  // Sonic 3 with generation_config.speed support (via patched plugin)
  // Maya voice: warm, calm — good for healthcare with elderly patients
  const baseTTS = new cartesia.TTS({
    apiKey: config.cartesia.apiKey,
    voice: config.cartesia.voiceId,
    model: 'sonic-3-2026-01-12',
    sampleRate: 24000,
    emotion: ['calm'],
  });

  // Wrap the synthesize method to filter text and apply current speed
  const originalSynthesize = baseTTS.synthesize.bind(baseTTS);
  baseTTS.synthesize = function (text: string, connOptions?: unknown, abortSignal?: AbortSignal) {
    const cleanedText = cleanTextForTTS(text);
    const effectiveSpeed = applyTTSSpeed(baseTTS, speedState, 'speed');

    if (effectiveSpeed !== 1.0) {
      logger.debug({
        speed: effectiveSpeed,
        forced: speedState.forcedSpeedMultiplier !== null,
        text: cleanedText.substring(0, 50),
      }, 'TTS synthesis with dynamic speed (Cartesia)');
    }

    // Call original with proper types (connOptions is APIConnectOptions from @livekit/agents)
    return originalSynthesize(cleanedText, connOptions as Parameters<typeof originalSynthesize>[1], abortSignal);
  };

  // Wrap stream() - the LiveKit agent session uses streaming for Cartesia,
  // so speed must also be applied here (not just in synthesize)
  const originalStream = baseTTS.stream.bind(baseTTS);
  baseTTS.stream = function () {
    const effectiveSpeed = applyTTSSpeed(baseTTS, speedState, 'speed');

    if (effectiveSpeed !== 1.0) {
      logger.debug({
        speed: effectiveSpeed,
        forced: speedState.forcedSpeedMultiplier !== null,
      }, 'TTS stream with dynamic speed (Cartesia)');
    }

    return originalStream();
  };

  return baseTTS;
}

/**
 * Create a Rime TTS instance with dynamic speed support
 *
 * NOTE: Using official plugin which has higher latency (~1-2s) due to non-streaming.
 * Custom streaming implementation is in src/tts/streaming-rime.ts but has issues.
 *
 * Rime models:
 * - mistv2: Fast and efficient
 * - arcana: More expressive
 *
 * Speed is controlled via speedAlpha (0.5 = slow, 1.0 = normal, 2.0 = fast)
 */
function createRimeTTS(speedState: TTSSpeedState): rime.TTS {
  if (!config.rime) {
    throw new Error('Rime TTS configuration is missing. Set RIME_API_KEY environment variable.');
  }

  const baseTTS = new rime.TTS({
    apiKey: config.rime.apiKey,
    speaker: config.rime.speaker,
    modelId: config.rime.model,
    speedAlpha: 1.0,
  });

  logger.info({
    model: config.rime.model,
    speaker: config.rime.speaker,
    note: 'Using official plugin (non-streaming, higher latency)',
  }, 'Rime TTS initialized');

  // Wrap the synthesize method to filter text and apply current speed
  const originalSynthesize = baseTTS.synthesize.bind(baseTTS);
  baseTTS.synthesize = function (text: string, connOptions?: unknown, abortSignal?: AbortSignal) {
    const cleanedText = cleanTextForTTS(text);
    const effectiveSpeed = applyTTSSpeed(baseTTS, speedState, 'speedAlpha');

    if (effectiveSpeed !== 1.0) {
      logger.debug({
        speedAlpha: effectiveSpeed,
        forced: speedState.forcedSpeedMultiplier !== null,
        text: cleanedText.substring(0, 50),
      }, 'TTS synthesis with dynamic speed (Rime)');
    }

    return originalSynthesize(cleanedText, connOptions as Parameters<typeof originalSynthesize>[1], abortSignal);
  };

  return baseTTS;
}

/**
 * Create a TTS instance based on configured provider
 * Supports dynamic speed adjustment based on caller's speaking pace
 *
 * @param speedState Shared state object for dynamic speed updates
 */
function createFilteredTTS(speedState: TTSSpeedState): TTSInstance {
  const provider = config.ttsProvider;

  if (provider === 'rime') {
    logger.info({
      provider: 'rime',
      model: config.rime?.model,
      speaker: config.rime?.speaker,
    }, 'Using Rime TTS');
    return createRimeTTS(speedState);
  }

  // Default to Cartesia
  logger.info({
    provider: 'cartesia',
    model: 'sonic-3-2026-01-12',
    voice: config.cartesia.voiceId,
  }, 'Using Cartesia TTS');
  return createCartesiaTTS(speedState);
}

/**
 * Qwen3-optimized LLM wrapper that adds stop sequences and disables thinking mode.
 *
 * Qwen3 has a "thinking mode" that outputs <think>...</think> blocks and can
 * generate transcript-style output like [User: "..."] predicting user responses.
 * This wrapper injects parameters to disable that behavior:
 *
 * - reasoning_effort: "none" - Disables thinking/reasoning at Groq API level
 * - stop sequences - Prevents generation of thinking tags and user predictions
 *
 * Reference: https://console.groq.com/docs/reasoning
 */
class Qwen3VoiceLLM extends openai.LLM {
  chat(params: Parameters<openai.LLM['chat']>[0]): ReturnType<openai.LLM['chat']> {
    // Merge our Qwen3-specific parameters with any existing extraKwargs
    const enhancedParams = {
      ...params,
      extraKwargs: {
        ...params.extraKwargs,
        // Groq-specific: disable reasoning/thinking mode entirely
        reasoning_effort: 'none',
        // Stop sequences to prevent thinking tags and user predictions
        // NOTE: Groq allows maximum 4 stop sequences
        stop: ['<think>', '[User:', '[Speaker:', '[Caller:'],
      },
    };

    logger.debug({
      model: this.model,
      reasoning_effort: 'none',
      stop: enhancedParams.extraKwargs.stop,
    }, 'Qwen3 LLM chat with voice-optimized parameters');

    return super.chat(enhancedParams);
  }
}

/**
 * Create the LLM instance based on configured adapter type
 *
 * NOTE: Anthropic's API is NOT OpenAI-compatible, so we cannot use openai.LLM with it.
 * Using Groq with Qwen 3 32B in non-thinking mode for fast, natural dialogue.
 * ~400 tokens/sec throughput.
 */
function createLLM(): openai.LLM {
  // Using Qwen 3 32B on Groq - optimized for natural dialogue without reasoning overhead
  // Non-thinking mode settings from Groq docs for conversational use
  logger.info('Using Groq LLM (Qwen 3 32B) - non-thinking mode with voice optimizations');
  return new Qwen3VoiceLLM({
    apiKey: config.groq.apiKey,
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'qwen/qwen3-32b',
    temperature: 0.6,  // Slightly lower for more focused output (Qwen3 non-thinking recommendation)
  });
}

/**
 * Luna - Healthcare scheduling assistant with appointment context
 */
class HealthcareAssistant extends voice.Agent {
  private stateMachine: ConversationStateMachine;
  private appointmentVariables: AppointmentVariables;
  private shouldDisconnect: boolean = false;
  private _disconnectFlag: { value: boolean } = { value: false };
  private adapterType: LLMAdapterType;

  constructor(
    callId: string,
    roomName: string,
    adapterType: LLMAdapterType,
    appointmentVars?: AppointmentVariables
  ) {
    // Use provided variables or defaults
    const variables = appointmentVars ?? DEFAULT_APPOINTMENT_VARIABLES;

    // Substitute variables into Luna's prompt
    const personalizedPrompt = substituteVariables(LUNA_SYSTEM_PROMPT, variables);

    // Create LLM based on adapter type
    const llmInstance = createLLM();

    // Create a mutable flag object that can be captured before super() is called
    // The tool execution happens later when the flag is accessible
    const disconnectFlag = { value: false };

    super({
      instructions: personalizedPrompt,
      llm: llmInstance,
      tools: {
        end_call: llm.tool({
          description: endCallTool.description,
          parameters: z.object({
            reason: z.enum(['completed', 'wrong_number', 'patient_unavailable', 'bad_connection']),
            summary: z.string().optional(),
          }),
          execute: async (params: { reason: 'completed' | 'wrong_number' | 'patient_unavailable' | 'bad_connection'; summary?: string }) => {
            disconnectFlag.value = true;
            return endCallTool.function(params);
          },
        }),
      },
    });

    // Store the flag reference so we can check it
    this._disconnectFlag = disconnectFlag;
    this.adapterType = adapterType;
    this.appointmentVariables = variables;
    this.stateMachine = new ConversationStateMachine(callId, roomName, 'inbound');

    logger.info(
      {
        callId,
        roomName,
        adapterType,
        patient: `${variables.first_name} ${variables.last_name}`,
        appointment: `${variables.appointment_date} at ${variables.appointment_time}`,
        provider: `Dr. ${variables.provider_last_name}`,
      },
      'Luna assistant initialized with appointment context'
    );
  }

  getStateMachine(): ConversationStateMachine {
    return this.stateMachine;
  }

  getAppointmentVariables(): AppointmentVariables {
    return this.appointmentVariables;
  }

  getAdapterType(): LLMAdapterType {
    return this.adapterType;
  }

  markForDisconnection(): void {
    this.shouldDisconnect = true;
    logger.info('Call marked for disconnection by agent');
  }

  shouldEndCall(): boolean {
    return this.shouldDisconnect || this._disconnectFlag.value;
  }

  /**
   * Override ttsNode to filter text before speech synthesis.
   * This catches unwanted LLM output (function calls, meta-commentary)
   * at the text stream level before it reaches TTS.
   */
  async ttsNode(
    text: ReadableStream<string>,
    modelSettings: voice.ModelSettings,
  ): Promise<ReadableStream<import('@livekit/rtc-node').AudioFrame> | null> {
    // Create a filtered text stream
    const filteredText = new ReadableStream<string>({
      start: async (controller) => {
        const reader = text.getReader();

        const pump = async (): Promise<void> => {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }

          // Filter the text chunk - preserve whitespace, only skip if completely empty
          const filtered = this.filterTextForTTS(value);
          // IMPORTANT: Don't use .trim() here - whitespace between words must be preserved
          // Only skip if the filtered result is completely empty (not just whitespace)
          if (filtered.length > 0) {
            controller.enqueue(filtered);
          }

          return pump();
        };

        await pump();
      },
    });

    // Pass filtered text to default TTS implementation
    return voice.Agent.default.ttsNode(this, filteredText, modelSettings);
  }

  /**
   * Filter text content before TTS synthesis.
   * Removes function call syntax, meta-commentary, and other non-speech content.
   */
  private filterTextForTTS(text: string): string {
    let filtered = text;

    // Remove XML-style tags: <silence>, <thinking>, <function>, etc.
    filtered = filtered.replace(/<[^>]+>/gi, '');

    // Remove JSON-style function calls: {"function": ...} or {"name": "end_call"...}
    filtered = filtered.replace(/\{[^}]*"(?:function|name|reason|summary)"[^}]*\}?/gi, '');
    filtered = filtered.replace(/\{\s*"name"\s*:\s*"[^"]*"[^}]*/gi, '');

    // Remove standalone function references
    filtered = filtered.replace(/\bfunction\s*[=:]\s*\w+/gi, '');
    filtered = filtered.replace(/\bend_call\s*\([^)]*\)/gi, '');
    filtered = filtered.replace(/"name"\s*:\s*"end_call"/gi, '');

    // Remove meta-commentary phrases
    filtered = filtered.replace(/\b(?:the call has been|call ended|successfully ended|waiting for|ignoring)\b[^.!?]*/gi, '');

    // Remove transcript annotations [User: "..."] etc.
    filtered = filtered.replace(/\[(?:User|Speaker|Caller|Patient|Agent):\s*"[^"]*"\]/gi, '');
    filtered = filtered.replace(/\[(?:User|Speaker|Caller|Patient|Agent)\s+said[^\]]*\]/gi, '');

    // Remove thinking/reasoning markers
    filtered = filtered.replace(/\*\*?[^*]+\*\*?/g, '');
    filtered = filtered.replace(/\[\/?(?:thinking|silence|pause|wait)\]/gi, '');

    // Clean up double spaces but preserve single spaces
    filtered = filtered.replace(/\s{2,}/g, ' ');

    // Log if we filtered something significant
    if (filtered !== text && text.trim()) {
      logger.debug({
        original: text.substring(0, 80),
        filtered: filtered.substring(0, 80),
      }, 'Filtered text before TTS');
    }

    return filtered;
  }
}

/**
 * Fetch appointment details from backend based on caller phone number
 * Returns AppointmentVariables format for prompt substitution
 */
async function fetchAppointmentDetails(
  callerPhone: string | undefined,
  callId: string
): Promise<AppointmentVariables | null> {
  if (!callerPhone) {
    logger.debug({ callId }, 'No caller phone number available');
    return null;
  }

  try {
    const backend = getBackendClient();

    // Lookup patient by phone number
    const patient = await backend.lookupPatient({ phoneNumber: callerPhone });
    if (!patient) {
      logger.info({ callId, callerPhone }, 'No patient found for phone number');
      return null;
    }

    // Get upcoming appointment
    const appointment = await backend.getUpcomingAppointment(patient.id);
    if (!appointment) {
      logger.info({ callId, patientId: patient.id }, 'No upcoming appointment found');
      return null;
    }

    // Get provider details
    const provider = await backend.getProvider(appointment.providerId);

    // Format the appointment date and time
    const scheduledDate = new Date(appointment.scheduledAt);
    const appointmentDate = scheduledDate.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
    });
    const appointmentTime = scheduledDate.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    // Parse provider name (assumes "First Last" or "Dr. First Last" format)
    const providerNameParts = (provider?.name || appointment.providerName || 'Provider').split(' ');
    const providerFirstName = providerNameParts[0]?.replace('Dr.', '').trim() || '';
    const providerLastName = providerNameParts.slice(1).join(' ') || providerNameParts[0] || '';

    const variables: AppointmentVariables = {
      first_name: patient.firstName,
      last_name: patient.lastName,
      mrn: patient.id,
      phone_number: patient.phoneNumber,
      provider_first_name: providerFirstName,
      provider_last_name: providerLastName,
      provider_specialty: provider?.specialty || 'General',
      appointment_date: appointmentDate,
      appointment_time: appointmentTime,
      visit_reason: appointment.type || 'Appointment',
      authorized_caretakers: [],
    };

    logger.info(
      {
        callId,
        patient: `${patient.firstName} ${patient.lastName}`,
        appointment: `${appointmentDate} at ${appointmentTime}`,
        provider: provider?.name || appointment.providerName,
      },
      'Fetched appointment details from backend'
    );

    return variables;
  } catch (error) {
    logger.error({ error, callId, callerPhone }, 'Failed to fetch appointment details from backend');
    return null;
  }
}

/**
 * Extract caller phone number from SIP participant metadata or room name
 */
function extractCallerPhone(ctx: JobContext): string | undefined {
  // Try to get phone from room metadata
  const roomMetadata = ctx.room.metadata;
  if (roomMetadata) {
    try {
      const metadata = JSON.parse(roomMetadata);
      if (metadata.callerPhone) return metadata.callerPhone;
      if (metadata.fromNumber) return metadata.fromNumber;
    } catch {
      // Not JSON metadata
    }
  }

  // Try to extract from room name
  const roomName = ctx.job.room?.name || ctx.room.name || '';

  // Handle new SIP dispatch format: room-_+12129698870_ca89nakGXmUX
  // The phone number is between the underscores
  if (roomName.startsWith('room-_')) {
    const parts = roomName.split('_');
    if (parts.length >= 2 && parts[1]) {
      const phonePart = parts[1]; // +12129698870
      if (/^\+?\d{10,15}$/.test(phonePart)) {
        return phonePart;
      }
    }
  }

  // Handle older format: inbound-+12125551234-abc123
  if (!roomName.startsWith('room-')) {
    const phoneMatch = roomName.match(/\+?\d{10,15}/);
    if (phoneMatch) {
      return phoneMatch[0];
    }
  }

  // Try to extract from SIP participant identity
  // SIP participants often have identity like "sip_+12125551234"
  for (const participant of ctx.room.remoteParticipants.values()) {
    const identity = participant.identity;
    if (identity.startsWith('sip_')) {
      const phone = identity.replace('sip_', '');
      if (/\+?\d{10,15}/.test(phone)) {
        return phone;
      }
    }
    // Also check participant metadata
    if (participant.metadata) {
      try {
        const meta = JSON.parse(participant.metadata);
        if (meta.phoneNumber) return meta.phoneNumber;
        if (meta.callerPhone) return meta.callerPhone;
      } catch {
        // Not JSON
      }
    }
  }

  // Try job metadata
  if (ctx.job.metadata) {
    try {
      const jobMeta = JSON.parse(ctx.job.metadata);
      if (jobMeta.phoneNumber) return jobMeta.phoneNumber;
      if (jobMeta.callerPhone) return jobMeta.callerPhone;
      if (jobMeta.sipCallerId) return jobMeta.sipCallerId;
    } catch {
      // Not JSON
    }
  }

  return undefined;
}

/**
 * Detect if a message contains goodbye phrases indicating call should end
 */
function detectGoodbyePhrase(message: string): boolean {
  const lowerMessage = message.toLowerCase();
  const hasGoodbye = GOODBYE_PHRASES.some((phrase) => lowerMessage.includes(phrase));
  return hasGoodbye && lowerMessage.includes('goodbye');
}

/**
 * Detect conversation phase based on agent message content
 */
function detectPhase(message: string): ConversationPhase | null {
  const lowerMessage = message.toLowerCase();

  // Farewell phase - ending the call
  if (
    lowerMessage.includes('goodbye') ||
    lowerMessage.includes('take care') ||
    lowerMessage.includes('have a great day')
  ) {
    return 'farewell';
  }

  // Confirmation phase - confirming actions taken
  if (
    lowerMessage.includes('confirmed') ||
    lowerMessage.includes('all set') ||
    lowerMessage.includes('you\'re all set') ||
    lowerMessage.includes('appointment is scheduled') ||
    lowerMessage.includes('appointment has been') ||
    lowerMessage.includes('i\'ve confirmed') ||
    lowerMessage.includes('we\'ve confirmed') ||
    lowerMessage.includes('that\'s confirmed')
  ) {
    return 'confirmation';
  }

  // Action execution - discussing specific actions
  if (
    lowerMessage.includes('reschedul') ||
    lowerMessage.includes('cancel') ||
    lowerMessage.includes('would you like to') ||
    lowerMessage.includes('i can help you') ||
    lowerMessage.includes('let me') ||
    lowerMessage.includes('i\'ll') ||
    lowerMessage.includes('available times') ||
    lowerMessage.includes('available slots')
  ) {
    return 'action_execution';
  }

  // Intent discovery - asking about purpose
  if (
    lowerMessage.includes('how can i help') ||
    lowerMessage.includes('what can i') ||
    lowerMessage.includes('calling to confirm') ||
    lowerMessage.includes('calling about') ||
    lowerMessage.includes('regarding your appointment')
  ) {
    return 'intent_discovery';
  }

  // Identification phase - verifying identity
  if (
    lowerMessage.includes('may i speak with') ||
    lowerMessage.includes('is this') ||
    lowerMessage.includes('am i speaking with') ||
    lowerMessage.includes('verify') ||
    lowerMessage.includes('confirm your')
  ) {
    return 'identification';
  }

  // Greeting phase - initial hello
  if (
    lowerMessage.includes('hello') ||
    lowerMessage.includes('hi,') ||
    lowerMessage.includes('good morning') ||
    lowerMessage.includes('good afternoon') ||
    lowerMessage.includes('this is luna') ||
    lowerMessage.includes('i\'m luna')
  ) {
    return 'greeting';
  }

  return null; // No phase change detected
}

/**
 * Cleanup orphaned calls from previous agent crashes
 * Marks any calls still in 'connected' status as 'ended' with reason 'agent_restart'
 */
async function cleanupOrphanedCalls(): Promise<void> {
  try {
    const redis = getRedisClient();
    const keys = await redis.keys('call:*');

    let orphanedCount = 0;
    for (const key of keys) {
      const callId = key.replace('call:', '');
      const state = await getCallState(callId);

      if (state?.status === 'connected') {
        orphanedCount++;
        await updateCallState(callId, {
          status: 'ended',
          endedAt: new Date().toISOString(),
          metadata: {
            ...state.metadata,
            disconnectReason: 'agent_restart',
          },
        });
        logger.info({ callId }, 'Cleaned up orphaned call state');
      }
    }

    if (orphanedCount > 0) {
      logger.info({ orphanedCount }, 'Orphaned calls cleanup complete');
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to cleanup orphaned calls - continuing startup');
  }
}

/**
 * Agent definition with Krisp noise cancellation
 */
export default defineAgent({
  // Prewarm: Load models before accepting jobs
  prewarm: async (proc: JobProcess) => {
    logger.info('Prewarming agent - loading Silero VAD model');

    // Initialize Langfuse in the worker process (this is where spans are created)
    // The module-level init runs in the parent process, but we need it here too
    if (process.env.LANGFUSE_SECRET_KEY) {
      const langfuseInitialized = await initLangfuse();
      if (langfuseInitialized) {
        logger.info({ baseUrl: process.env.LANGFUSE_BASE_URL }, 'Langfuse initialized in worker process');
      }
    }

    // Cleanup orphaned calls from previous crashes (non-blocking with 2s timeout)
    // Don't let Redis issues block agent initialization
    const cleanupPromise = cleanupOrphanedCalls().catch((err) => {
      logger.warn({ error: err }, 'Failed to cleanup orphaned calls during prewarm');
    });
    const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, 2000));
    await Promise.race([cleanupPromise, timeoutPromise]);
    // Configure VAD for telephony with VERY reduced sensitivity to background noise
    // This helps ignore TV audio, background conversations, etc.
    proc.userData.vad = await silero.VAD.load({
      // High activation threshold to require clear, close speech
      // Default is ~0.5, we use 0.85 to filter background sounds
      activationThreshold: 0.85,
      // Require 300ms of sustained speech to trigger (default is 50ms)
      // This filters out brief background sounds
      minSpeechDuration: 0.3,
      // Configurable silence duration for turn detection
      // Default 0.7s (reduced from 1.0s for faster response)
      minSilenceDuration: TURN_DETECTION_CONFIG.minSilenceDuration,
      // Telephony uses 8kHz sample rate
      sampleRate: 8000,
    });
    logger.info({
      threshold: 0.85,
      minSpeech: 300,
      minSilence: TURN_DETECTION_CONFIG.minSilenceDuration * 1000,
    }, 'Silero VAD model loaded with configurable settings');

    // Download LiveKit turn detector model if enabled
    if (TURN_DETECTION_CONFIG.useLiveKitTurnDetector) {
      try {
        logger.info('Downloading LiveKit turn detector model (MultilingualModel)');
        // The model download is handled automatically by the plugin on first use
        // but we can pre-warm by creating an instance
        logger.info('LiveKit turn detector ready');
      } catch (error) {
        logger.warn({ error }, 'Failed to pre-warm turn detector - will download on first use');
      }
    }
  },

  // Entry: Handle each incoming call/room
  entry: async (ctx: JobContext) => {
    // Get room name from job context (available before room connection)
    const roomName = ctx.job.room?.name || ctx.room.name || `room-${Date.now()}`;
    const callId = roomName.replace(/^(inbound|outbound)-/, '') || `call-${Date.now()}`;

    // Check if this job is for an observer (dashboard listen-in)
    // Observers have identity starting with "observer-" and should not trigger agent sessions
    const participantIdentity = ctx.job.participant?.identity || '';
    if (participantIdentity.startsWith('observer-')) {
      logger.info({ callId, participantIdentity }, 'Ignoring observer participant - no agent session needed');
      return; // Exit early, don't create agent session for observers
    }

    // Debug: Log available context for phone extraction
    logger.debug(
      {
        roomName,
        callId,
        roomMetadata: ctx.room.metadata,
        jobMetadata: ctx.job.metadata,
        jobRoomName: ctx.job.room?.name,
        participantCount: ctx.room.remoteParticipants.size,
        participantIdentities: Array.from(ctx.room.remoteParticipants.values()).map(
          (p) => ({ identity: p.identity, metadata: p.metadata })
        ),
      },
      'Agent entry context (debug)'
    );

    logger.info({ roomName, callId, llmAdapterType }, 'Agent joining room');

    // ========================================================================
    // ZOMBIE CALL PREVENTION: Track SIP caller state BEFORE connecting
    // This fixes race condition where caller disconnects before agent joins
    // ========================================================================
    let sipCallerConnected = false;
    let sipCallerDisconnected = false;
    let sipCallerIdentity: string | null = null;

    // Register disconnect listener BEFORE connecting to catch early disconnects
    ctx.room.on('participantConnected', (participant) => {
      const identity = participant.identity;
      // SIP callers have identity like "sip_+12125551234" or phone number format
      if (identity.startsWith('sip_') || /^\+?\d{10,15}$/.test(identity)) {
        sipCallerConnected = true;
        sipCallerIdentity = identity;
        logger.info({ callId, identity }, 'SIP caller connected (pre-connect listener)');
      }
    });

    ctx.room.on('participantDisconnected', (participant) => {
      const identity = participant.identity;
      // Check if this is the SIP caller (not an observer)
      if (identity.startsWith('sip_') || /^\+?\d{10,15}$/.test(identity)) {
        sipCallerDisconnected = true;
        logger.info({ callId, identity }, 'SIP caller disconnected (pre-connect listener)');

        // Mark call as ended immediately - don't wait for shutdown callback
        updateCallState(callId, {
          status: 'ended',
          endedAt: new Date().toISOString(),
          metadata: {
            disconnectReason: 'caller_hangup_early',
          },
        }).catch((err) => {
          logger.warn({ error: err, callId }, 'Failed to update call state on early disconnect');
        });
      }
    });

    // Set Langfuse session metadata for this call (groups all traces together)
    // This follows the official LiveKit + Langfuse pattern
    setLangfuseSession(roomName, {
      'call.id': callId,
    });

    // Try to fetch appointment details from backend
    // Falls back to defaults if backend is unavailable or no data found
    const callerPhone = extractCallerPhone(ctx);
    logger.debug({ callId, callerPhone }, 'Extracted caller phone');
    const appointmentVars = await fetchAppointmentDetails(callerPhone, callId);

    // Initialize Redis call state for dashboard tracking
    // Create default speaker entry for caller (will be updated by diarization)
    const defaultSpeakers: Record<number, CallSpeakerInfo> = {
      0: {
        speakerId: 0,
        label: appointmentVars
          ? `${appointmentVars.first_name} ${appointmentVars.last_name}`
          : 'Caller',
        relationship: 'patient',
        wordCount: 0,
        speakingDuration: 0,
        firstSeenAt: 0,
        lastSeenAt: 0,
      },
    };

    // Build call configuration snapshot
    const callConfiguration: CallConfiguration = {
      llm: {
        provider: 'groq',
        model: 'qwen/qwen3-32b',
        temperature: 0.7,
      },
      stt: {
        provider: 'deepgram',
        model: 'flux-general-en',
        language: 'en',
        eotThreshold: TURN_DETECTION_CONFIG.eotThreshold,
        eotTimeoutMs: TURN_DETECTION_CONFIG.eotTimeoutMs,
      },
      tts: {
        provider: config.ttsProvider,
        model: config.ttsProvider === 'rime' ? config.rime?.model || 'mistv2' : 'sonic-3-2026-01-12',
        voice: config.ttsProvider === 'rime' ? config.rime?.speaker || 'cove' : config.cartesia.voiceId,
      },
      vad: {
        provider: 'silero',
        activationThreshold: 0.85,
        minSpeechDuration: 0.3,
        minSilenceDuration: TURN_DETECTION_CONFIG.minSilenceDuration,
      },
      noiseCancellation: {
        enabled: !!krispOptions,
        provider: krispOptions ? 'krisp' : undefined,
        mode: krispOptions ? 'telephony_background_voice' : undefined,
      },
      turnDetection: TURN_DETECTION_CONFIG.useLiveKitTurnDetector ? 'livekit-multilingual' : 'stt',
      diarization: {
        enabled: !!config.pyannote,
        provider: config.pyannote ? 'pyannote' : undefined,
        mode: config.pyannote?.mode,
        minSpeakers: 1,
        maxSpeakers: 4,
      },
      voiceOptions: {
        preemptiveGeneration: true,
        minInterruptionWords: 2,
        minEndpointingDelay: TURN_DETECTION_CONFIG.minEndpointingDelay,
        maxEndpointingDelay: TURN_DETECTION_CONFIG.maxEndpointingDelay,
      },
    };

    const initialCallState: CallState = {
      callId,
      roomName,
      participantId: ctx.room.localParticipant?.sid || '',
      phoneNumber: callerPhone || 'unknown',
      direction: roomName.startsWith('outbound') ? 'outbound' : 'inbound',
      status: 'connected',
      startedAt: new Date().toISOString(),
      connectedAt: new Date().toISOString(),
      patientId: appointmentVars?.mrn,
      conversationHistory: [],
      speakers: defaultSpeakers,
      speakerCount: 1,
      configuration: callConfiguration,
      metadata: {
        patientName: appointmentVars
          ? `${appointmentVars.first_name} ${appointmentVars.last_name}`
          : undefined,
        providerName: appointmentVars
          ? `Dr. ${appointmentVars.provider_last_name}`
          : undefined,
        appointmentDate: appointmentVars?.appointment_date,
        appointmentTime: appointmentVars?.appointment_time,
        phase: 'greeting' as ConversationPhase,
        agentId: 'livekit-agent',
        agentName: 'Luna',
        // Infrastructure tracking
        infraSource: process.env.INFRA_SOURCE || 'local',
        hostname: os.hostname(),
        livekitUrl: config.livekit.url,
        agentVersion: packageJson.version,
      },
    };

    // FAIL-FAST: Redis initialization must succeed or abort the call
    // This prevents inconsistent state where agent runs but dashboard can't track
    try {
      await setCallState(initialCallState);
      await mapRoomToCall(roomName, callId);
      logger.info({ callId, roomName }, 'Call state initialized in Redis');
    } catch (error) {
      logger.error({ error, callId }, 'Failed to initialize call state in Redis - aborting call');
      // Don't continue with broken state - this would create a zombie call
      throw error;
    }

    // Use fetched variables or fall back to defaults
    const assistant = new HealthcareAssistant(
      callId,
      roomName,
      llmAdapterType,
      appointmentVars ?? DEFAULT_APPOINTMENT_VARIABLES
    );

    // Load adaptive settings based on caller history (Phase 2)
    // For outbound calls, preferences are pre-loaded in room metadata by batch processor
    // For inbound calls, query MongoDB directly
    let adaptiveSettings!: AdaptiveCallSettings;
    const roomMeta = ctx.room.metadata;
    let preloadedFromMetadata = false;

    if (roomMeta) {
      try {
        const meta = JSON.parse(roomMeta);
        if (meta.adaptiveSettings?.source === 'learned' && meta.conversationPreferences) {
          // Use pre-loaded preferences from room metadata (outbound calls)
          adaptiveSettings = calculateInitialSettings(meta.conversationPreferences);
          preloadedFromMetadata = true;
        }
      } catch {
        // Not valid JSON or missing fields - fall through to MongoDB query
      }
    }

    if (!preloadedFromMetadata) {
      // Inbound calls or outbound without pre-loaded preferences - query MongoDB
      adaptiveSettings = await loadConversationPreferences(
        callerPhone,
        appointmentVars?.mrn
      );
    }

    // Compute per-caller endpointing delays by applying hesitation-type adjustment
    // to the base config. Cognitive hesitators get longer delays (+1.5s),
    // habitual filler users get shorter delays (-0.5s).
    const endpointingAdjustment = adaptiveSettings.endpointingDelayAdjustment;
    const adjustedMinEndpointing = Math.max(
      0.3,
      TURN_DETECTION_CONFIG.minEndpointingDelay + endpointingAdjustment
    );
    const adjustedMaxEndpointing = Math.max(
      adjustedMinEndpointing + 1.0,
      TURN_DETECTION_CONFIG.maxEndpointingDelay + endpointingAdjustment
    );

    logger.info({
      callId,
      callerPhone,
      confidence: adaptiveSettings.confidenceLevel,
      source: adaptiveSettings.source,
      preloadedFromMetadata,
      initialTTSSpeed: adaptiveSettings.initialTTSSpeed,
      conservativeTurnDetection: adaptiveSettings.conservativeTurnDetection,
      avgWPM: adaptiveSettings.preferences?.avgWPM,
      hesitationFrequency: adaptiveSettings.preferences?.hesitationFrequency,
      hesitationType: adaptiveSettings.preferences?.hesitationType,
      endpointingDelayAdjustment: endpointingAdjustment,
      adjustedMinEndpointing,
      adjustedMaxEndpointing,
    }, 'Loaded speaker preferences');

    // Initialize TTS speed state for dynamic pace matching
    // This state is shared between diarization handler and TTS
    // Start with learned speed for returning callers
    const ttsSpeedState: TTSSpeedState = {
      currentSpeed: adaptiveSettings.initialTTSSpeed,
      forcedSpeedMultiplier: null, // No forced override initially
    };

    // Track call start time for metrics
    const callStartTime = Date.now();

    // Initialize transcript validator for Revolut's Lesson #2
    // Ensures we don't commit turns before transcript arrives
    const transcriptValidator = new TranscriptValidator({
      minTranscriptLength: 3,
      transcriptTimeoutMs: 500,
    });
    transcriptValidator.setCallId(callId);

    // Initialize hesitation detector for Adaptive Turn Detection Phase 1
    // Detects "let me think" phrases and clears premature responses
    const hesitationDetector = new HesitationDetector();
    hesitationDetector.setCallId(callId);

    // Create voice agent session with Deepgram Flux STT and improved turn detection
    // Using LiveKit's context-aware turn detector for better end-of-turn prediction
    const session = new voice.AgentSession({
      vad: ctx.proc.userData.vad as silero.VAD,
      // Use STTv2 with Flux model - EOT settings as backup signal
      stt: new deepgram.STTv2({
        apiKey: config.deepgram.apiKey,
        model: 'flux-general-en',
        language: 'en',
        // Configurable EOT threshold (0.65 default, reduced from 0.7 for faster response)
        eotThreshold: TURN_DETECTION_CONFIG.eotThreshold,
        // Configurable EOT timeout (4000ms default, reduced from 5000ms)
        eotTimeoutMs: TURN_DETECTION_CONFIG.eotTimeoutMs,
      }),
      tts: createFilteredTTS(ttsSpeedState),
      // Use LiveKit's context-aware turn detector for better end-of-turn prediction
      // Falls back to STT-based detection if disabled via env var
      turnDetection: TURN_DETECTION_CONFIG.useLiveKitTurnDetector
        ? new livekit.turnDetector.MultilingualModel()
        : 'stt',
      voiceOptions: {
        // Allow preemptive generation with improved turn detection
        preemptiveGeneration: true,
        // Reduced from 5 to 2 words to allow easier barge-in/interruption
        minInterruptionWords: 2,
        // Endpointing delays adjusted per-caller by hesitation type (Phase 3D)
        minEndpointingDelay: adjustedMinEndpointing,
        maxEndpointingDelay: adjustedMaxEndpointing,
      },
    });

    logger.info({
      callId,
      useLiveKitTurnDetector: TURN_DETECTION_CONFIG.useLiveKitTurnDetector,
      eotThreshold: TURN_DETECTION_CONFIG.eotThreshold,
      eotTimeoutMs: TURN_DETECTION_CONFIG.eotTimeoutMs,
      minSilenceDuration: TURN_DETECTION_CONFIG.minSilenceDuration,
      baseMinEndpointing: TURN_DETECTION_CONFIG.minEndpointingDelay,
      baseMaxEndpointing: TURN_DETECTION_CONFIG.maxEndpointingDelay,
      adjustedMinEndpointing,
      adjustedMaxEndpointing,
      endpointingAdjustment,
    }, 'Turn detection configured');

    // Collect metrics including individual latency samples
    const usageCollector = new metrics.UsageCollector();
    const llmLatencies: number[] = [];
    const ttsLatencies: number[] = [];
    const sttLatencies: number[] = []; // transcriptionDelayMs from EOU metrics

    // Track transcript validator turn commits for metrics
    let turnCommitCount = 0;
    transcriptValidator.on('turnCommitted', (transcript) => {
      turnCommitCount++;
      logger.debug({
        callId,
        transcript: transcript.substring(0, 50),
        turnCommitCount,
      }, 'Turn committed with validated transcript');
    });

    // Process user input for hesitation detection and speed requests
    session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
      // Feed transcript to validator (Revolut's Lesson #2)
      transcriptValidator.onTranscript(ev.transcript, ev.isFinal);

      // Adaptive Turn Detection Phase 1: Hesitation Detection
      // Detect thinking phrases and clear premature responses
      const hesitationResult = hesitationDetector.analyze(ev.transcript, ev.isFinal);
      if (hesitationResult.intent === 'thinking') {
        // High confidence user needs time - cancel any pending response
        session.clearUserTurn();
        hesitationDetector.recordTurnCleared();
        logger.info({
          callId,
          trigger: hesitationResult.trigger,
          confidence: hesitationResult.confidence,
          transcript: ev.transcript.substring(0, 50),
        }, 'Thinking phrase detected - cleared user turn to wait for user');
        // Don't return - still process the transcript for speed requests etc.
      }

      // Detect explicit speed requests from user
      if (ev.isFinal) {
        const lowerTranscript = ev.transcript.toLowerCase();

        // Check for "speak slower" or "slow down" requests
        if (
          lowerTranscript.includes('speak slower') ||
          lowerTranscript.includes('slow down') ||
          lowerTranscript.includes('too fast') ||
          lowerTranscript.includes('can\'t understand')
        ) {
          ttsSpeedState.forcedSpeedMultiplier = 0.7;
          logger.info({
            callId,
            request: 'slower',
            newSpeed: 0.7,
            transcript: ev.transcript.substring(0, 50),
          }, 'User requested slower speech - applying forced speed override');
        }
        // Check for "speak faster" or "speed up" requests
        else if (
          lowerTranscript.includes('speak faster') ||
          lowerTranscript.includes('speed up') ||
          lowerTranscript.includes('talk faster')
        ) {
          ttsSpeedState.forcedSpeedMultiplier = 1.3;
          logger.info({
            callId,
            request: 'faster',
            newSpeed: 1.3,
            transcript: ev.transcript.substring(0, 50),
          }, 'User requested faster speech - applying forced speed override');
        }

        logger.debug({
          callId,
          transcript: ev.transcript.substring(0, 50),
        }, 'User input transcribed');
      }
    });

    // Reset transcript validator when user starts speaking (new turn)
    // Use UserStateChanged event to detect speaking state transitions
    session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev) => {
      if (ev.newState === 'speaking' && ev.oldState !== 'speaking') {
        transcriptValidator.onUserSpeechStart();
        logger.debug({ callId, transition: `${ev.oldState} -> ${ev.newState}` }, 'User started speaking');
      }
    });

    // Track agent state changes for metrics
    // Note: false interruptions are handled by the turn detector automatically
    let falseInterruptionCount = 0;
    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev) => {
      // Log significant state transitions
      if (ev.oldState === 'speaking' && ev.newState === 'listening') {
        logger.debug({ callId, transition: `${ev.oldState} -> ${ev.newState}` }, 'Agent stopped speaking');
      }
    });

    session.on(voice.AgentSessionEventTypes.MetricsCollected, (ev) => {
      metrics.logMetrics(ev.metrics);
      usageCollector.collect(ev.metrics);

      // Debug: log metrics type and structure
      logger.debug({
        metricsType: ev.metrics.type,
        hasttftMs: 'ttftMs' in ev.metrics,
        hasttfbMs: 'ttfbMs' in ev.metrics,
        metricsKeys: Object.keys(ev.metrics),
      }, 'Metrics event received');

      // Collect individual latency samples for averaging
      // Note: Langfuse receives traces automatically via LiveKit's OpenTelemetry
      if (ev.metrics.type === 'llm_metrics' && ev.metrics.ttftMs > 0) {
        const llmMetrics = ev.metrics;
        llmLatencies.push(llmMetrics.ttftMs);
        logger.debug({ ttftMs: llmMetrics.ttftMs, samples: llmLatencies.length }, 'LLM latency sample collected');

        // Alert on high LLM latency
        alertHighLatency('llm_ttft', llmMetrics.ttftMs, {
          callId,
          provider: 'groq',
          samples: llmLatencies.length,
        });
      } else if (ev.metrics.type === 'tts_metrics' && ev.metrics.ttfbMs > 0) {
        const ttsMetrics = ev.metrics;
        ttsLatencies.push(ttsMetrics.ttfbMs);
        logger.debug({ ttfbMs: ttsMetrics.ttfbMs, samples: ttsLatencies.length }, 'TTS latency sample collected');

        // Alert on high TTS latency
        alertHighLatency('tts_ttfb', ttsMetrics.ttfbMs, {
          callId,
          provider: config.ttsProvider,
          samples: ttsLatencies.length,
        });
      } else if (ev.metrics.type === 'stt_metrics') {
        const sttMetrics = ev.metrics;
        logger.debug({
          audioDurationMs: sttMetrics.audioDurationMs,
          durationMs: sttMetrics.durationMs,
          streamed: sttMetrics.streamed,
        }, 'STT metrics collected');
      } else if (ev.metrics.type === 'eou_metrics') {
        const eouMetrics = ev.metrics;
        // Collect STT latency (transcriptionDelayMs is the actual time to transcribe)
        if (eouMetrics.transcriptionDelayMs > 0) {
          sttLatencies.push(eouMetrics.transcriptionDelayMs);
          logger.debug({
            transcriptionDelayMs: eouMetrics.transcriptionDelayMs,
            samples: sttLatencies.length,
          }, 'STT latency sample collected');
        }
      }
    });

    // Monitor for agent speech completion to detect goodbye phrases
    // This is the fallback for LLMs that don't support tool calling (Groq)
    // When using Mastra with Claude, the end_call tool provides explicit termination
    session.on(
      voice.AgentSessionEventTypes.ConversationItemAdded,
      async (ev: { item: { role: string; textContent?: string } }) => {
        const message = ev.item.textContent || '';
        const role = ev.item.role as 'user' | 'assistant';

        // Track conversation history in Redis for dashboard
        try {
          const currentState = await import('../src/state/redis.client.js').then((m) =>
            m.getCallState(callId)
          );
          if (currentState) {
            currentState.conversationHistory.push({
              role,
              content: message,
              timestamp: new Date().toISOString(),
            });
            // Keep only last 20 turns to avoid Redis bloat
            if (currentState.conversationHistory.length > 20) {
              currentState.conversationHistory = currentState.conversationHistory.slice(-20);
            }
            await updateCallState(callId, {
              conversationHistory: currentState.conversationHistory,
            });
          }
        } catch (error) {
          logger.warn({ error, callId }, 'Failed to update conversation history in Redis');
        }

        // Only process agent messages for phase detection and goodbye
        if (role !== 'assistant') return;

        // Detect and update conversation phase
        const detectedPhase = detectPhase(message);
        if (detectedPhase) {
          const currentPhase = assistant.getStateMachine().getPhase();
          if (detectedPhase !== currentPhase) {
            // Transition the state machine
            assistant.getStateMachine().transitionTo(detectedPhase, `detected_in_message`);

            // Update phase in Redis for dashboard
            try {
              await updateCallState(callId, {
                metadata: {
                  ...initialCallState.metadata,
                  phase: detectedPhase,
                },
              });
              logger.debug({ callId, from: currentPhase, to: detectedPhase }, 'Phase updated in Redis');
            } catch (error) {
              logger.warn({ error, callId }, 'Failed to update phase in Redis');
            }
          }
        }

        // For Groq adapter: detect goodbye phrases and trigger disconnection
        // For Mastra adapter: This is a fallback in case tool calling fails
        if (detectGoodbyePhrase(message)) {
          logger.info(
            {
              callId,
              message: message.substring(0, 100),
              reason: 'completed',
              adapter: assistant.getAdapterType(),
            },
            'Detected goodbye phrase - disconnecting in 3 seconds'
          );

          // Wait 3 seconds to ensure final audio plays out
          setTimeout(async () => {
            assistant.markForDisconnection();
            await ctx.room.disconnect();
            logger.info({ callId }, 'Call disconnected by agent after goodbye');
          }, 3000);
        }
      }
    );

    // Start session with Krisp telephony noise cancellation
    // Enable audio output to room so observers can listen in
    // Log Krisp status before starting
    if (krispLoadError) {
      logger.warn(
        { roomName, callId, error: krispLoadError },
        'Krisp noise cancellation failed to load - starting without noise cancellation'
      );
    } else if (krispOptions) {
      logger.info(
        { roomName, callId, modelPath: krispOptions.options?.modelPath },
        'Krisp noise cancellation enabled'
      );
    }

    // Connect to the room FIRST - required before session can subscribe to tracks
    try {
      await ctx.connect();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      alertCallFailure(`Failed to connect to room: ${errorMessage}`, {
        callId,
        roomName,
        phoneNumber: callerPhone,
        phase: 'connecting',
        errorType: 'room_connection_failed',
      });
      throw error;
    }

    logger.info(
      { roomName, callId, llmAdapterType },
      'Agent connected to room'
    );

    // ========================================================================
    // ZOMBIE CALL PREVENTION: Check if caller already disconnected or never joined
    // ========================================================================

    // Check if caller disconnected during our connection process
    if (sipCallerDisconnected) {
      logger.warn({ callId, sipCallerIdentity }, 'Caller disconnected during agent join - ending call');
      await updateCallState(callId, {
        status: 'ended',
        endedAt: new Date().toISOString(),
        metadata: {
          ...initialCallState.metadata,
          disconnectReason: 'caller_hangup_during_join',
        },
      });
      await ctx.room.disconnect();
      return; // Exit early - no point starting session
    }

    // Verify room has SIP caller participants (with timeout for late joiners)
    const PARTICIPANT_TIMEOUT_MS = 5000;
    const checkForSipCaller = (): boolean => {
      const participants = ctx.room.remoteParticipants;
      for (const participant of participants.values()) {
        const identity = participant.identity;
        if (identity.startsWith('sip_') || /^\+?\d{10,15}$/.test(identity)) {
          return true;
        }
      }
      return sipCallerConnected; // Also check our pre-connect flag
    };

    let hasSipCaller = checkForSipCaller();
    if (!hasSipCaller) {
      logger.debug({ callId }, 'No SIP caller detected yet - waiting up to 5s');
      // Wait for caller to join (they might be slightly delayed)
      await new Promise(resolve => setTimeout(resolve, PARTICIPANT_TIMEOUT_MS));

      // Check again after waiting
      hasSipCaller = checkForSipCaller();

      // Also check if they connected and disconnected while we waited
      if (sipCallerDisconnected) {
        logger.warn({ callId }, 'Caller disconnected while waiting - ending zombie call');
        await updateCallState(callId, {
          status: 'ended',
          endedAt: new Date().toISOString(),
          metadata: {
            ...initialCallState.metadata,
            disconnectReason: 'caller_hangup_during_wait',
          },
        });
        await ctx.room.disconnect();
        return;
      }

      if (!hasSipCaller) {
        logger.warn({ callId }, 'No SIP caller joined within timeout - ending zombie call');
        await updateCallState(callId, {
          status: 'ended',
          endedAt: new Date().toISOString(),
          metadata: {
            ...initialCallState.metadata,
            disconnectReason: 'no_caller_joined',
          },
        });
        await ctx.room.disconnect();
        return;
      }
    }

    logger.info({ callId, hasSipCaller, sipCallerIdentity }, 'SIP caller verified - proceeding with session');

    // Now start the voice session - room must be connected for track subscription
    try {
      await session.start({
        agent: assistant,
        room: ctx.room,
        inputOptions: {
          // Telephony-optimized background voice cancellation
          // Removes background noise AND other speakers
          // Use cached krispOptions if available
          ...(krispOptions ? { noiseCancellation: krispOptions } : {}),
        },
        outputOptions: {
          // Enable audio publishing to room for observer listen-in
          audioEnabled: true,
          transcriptionEnabled: true,
        },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      alertCallFailure(`Failed to start voice session: ${errorMessage}`, {
        callId,
        roomName,
        phoneNumber: callerPhone,
        phase: 'session_start',
        errorType: 'session_start_failed',
      });
      throw error;
    }

    logger.info(
      { roomName, callId, llmAdapterType, krispEnabled: !!krispOptions },
      'Agent session started'
    );

    // Track active call for supervisor heartbeat
    activeCallCount++;

    // Send heartbeat to supervisor process if running under one
    let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    if (process.send) {
      heartbeatInterval = setInterval(() => {
        process.send?.({
          type: 'heartbeat',
          timestamp: Date.now(),
          activeCalls: activeCallCount,
          memory: process.memoryUsage().heapUsed,
        });
      }, 5000);

      logger.debug({ callId }, 'Heartbeat interval started for supervisor');
    }

    // Start recording for this call
    let recordingInfo: RecordingInfo | null = null;
    try {
      recordingInfo = await startRecording({
        roomName,
        callId,
        audioOnly: true,
        fileType: 'ogg',
      });
      if (recordingInfo.status !== 'failed') {
        logger.info({ callId, egressId: recordingInfo.egressId }, 'Recording started');
        // Store egressId in call metadata for later retrieval
        await updateCallState(callId, {
          metadata: {
            ...initialCallState.metadata,
            egressId: recordingInfo.egressId,
          },
        });
      } else {
        logger.warn({ callId, error: recordingInfo.error }, 'Failed to start recording');
        recordingInfo = null;
      }
    } catch (error) {
      logger.warn({ error, callId }, 'Recording not available - continuing without recording');
    }

    // Listen for participant connections to extract phone number from SIP identity
    ctx.room.on('participantConnected', async (participant) => {
      const identity = participant.identity;
      logger.debug({ callId, identity }, 'Participant connected');

      // Check if this is a SIP participant with phone number
      if (identity.startsWith('sip_')) {
        const phone = identity.replace('sip_', '');
        if (/^\+?\d{10,15}$/.test(phone)) {
          logger.info({ callId, phone }, 'Extracted phone from SIP participant');
          try {
            await updateCallState(callId, { phoneNumber: phone });
          } catch (error) {
            logger.warn({ error, callId }, 'Failed to update phone number in Redis');
          }
        }
      }
    });

    // Listen for participant disconnections to detect when caller hangs up
    // Note: Early disconnect detection is handled by pre-connect listener above
    // This handler manages disconnects that happen AFTER session is started
    ctx.room.on('participantDisconnected', async (participant) => {
      const identity = participant.identity;
      logger.info({ callId, identity }, 'Participant disconnected (post-session)');

      // Check if the disconnected participant is the SIP caller (not an observer)
      // SIP participants have identity like "sip_+12125551234" or phone number format
      const isSipCaller = identity.startsWith('sip_') || /^\+?\d{10,15}$/.test(identity);
      const isObserver = identity.startsWith('observer-');

      if (isSipCaller && !isObserver) {
        logger.info({ callId, identity }, 'Caller hung up - ending call');

        // Update our tracking flags
        sipCallerDisconnected = true;

        // Update call state to reflect caller disconnection
        try {
          await updateCallState(callId, {
            status: 'ended',
            endedAt: new Date().toISOString(),
            metadata: {
              ...initialCallState.metadata,
              disconnectReason: 'caller_hangup',
            },
          });
        } catch (error) {
          logger.warn({ error, callId }, 'Failed to update call state on caller disconnect');
        }

        // Disconnect from room to trigger shutdown callback
        // Longer delay (8s) to allow egress recording to capture audio before room closes
        // Room composite egress needs ~5-10s to initialize Chrome and start recording
        setTimeout(async () => {
          try {
            await ctx.room.disconnect();
            logger.info({ callId }, 'Room disconnected after caller hangup');
          } catch (error) {
            logger.warn({ error, callId }, 'Error disconnecting room after caller hangup');
          }
        }, 8000);
      }
    });

    // Update shutdown callback to persist call and handle recording
    ctx.addShutdownCallback(async () => {
      // Clear heartbeat interval and decrement call count
      if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }
      activeCallCount = Math.max(0, activeCallCount - 1);

      const summary = usageCollector.getSummary();
      logger.info({ callId, usage: summary }, 'Call usage summary');

      // Cleanup transcript validator
      transcriptValidator.dispose();

      // Log turn detection metrics
      logger.info({
        callId,
        turnCommitCount,
        falseInterruptionCount,
        turnDetectionMode: TURN_DETECTION_CONFIG.useLiveKitTurnDetector ? 'livekit-multilingual' : 'stt',
      }, 'Turn detection metrics summary');

      // Fetch call state for metrics and persistence
      const callState = await getCallState(callId);

      // Stop recording if active
      let audioUrl: string | undefined;
      let recordingDuration: number | undefined;
      if (recordingInfo && recordingInfo.egressId) {
        try {
          const stoppedRecording = await stopRecording(recordingInfo.egressId);
          if (stoppedRecording && stoppedRecording.status !== 'failed') {
            audioUrl = stoppedRecording.filePath;
            recordingDuration = stoppedRecording.duration;
            logger.info(
              { callId, audioUrl, recordingDuration },
              'Recording stopped successfully'
            );

            // Upload transcript to storage (reusing callState from earlier)
            try {
              if (callState?.conversationHistory?.length) {
                const storage = getStorageService();
                await storage.uploadTranscript(callId, callState.conversationHistory);
                logger.info({ callId }, 'Transcript uploaded to storage');
              }
            } catch (uploadError) {
              logger.warn({ error: uploadError, callId }, 'Failed to upload transcript');
            }
          }
        } catch (error) {
          logger.warn({ error, callId }, 'Failed to stop recording');
        }
      }

      // Calculate metrics once (reusing callState fetched earlier)
      const turnCount = callState?.conversationHistory?.length || 0;
      const totalTokens = (summary.llmPromptTokens || 0) + (summary.llmCompletionTokens || 0);
      const avgLLMLatency = llmLatencies.length > 0
        ? Math.round(llmLatencies.reduce((a, b) => a + b, 0) / llmLatencies.length)
        : 0;
      const avgTTSLatency = ttsLatencies.length > 0
        ? Math.round(ttsLatencies.reduce((a, b) => a + b, 0) / ttsLatencies.length)
        : 0;
      const avgSTTLatency = sttLatencies.length > 0
        ? Math.round(sttLatencies.reduce((a, b) => a + b, 0) / sttLatencies.length)
        : 0;

      // Get hesitation detection metrics
      const hesitationMetrics = hesitationDetector.getMetrics();

      const metricsData = {
        totalTokens,
        promptTokens: summary.llmPromptTokens || 0,
        completionTokens: summary.llmCompletionTokens || 0,
        avgLLMLatency,
        avgTTSLatency,
        avgSTTLatency,
        turnCount,
        // Adaptive turn detection metrics
        hesitationThinkingPhrases: hesitationMetrics.thinkingPhrasesDetected,
        hesitationTurnsCleared: hesitationMetrics.turnsCleared,
      };

      // Persist call to MongoDB with metrics
      try {
        if (callState) {
          await persistCall(callState, {
            audioUrl,
            recordingDuration,
            outcome: 'confirmed', // Default outcome, could be enhanced based on conversation
            metrics: metricsData,
          });
          logger.info(
            {
              callId,
              totalTokens,
              avgLLMLatency,
              avgTTSLatency,
              avgSTTLatency,
              turnCount,
              llmSamples: llmLatencies.length,
              ttsSamples: ttsLatencies.length,
              sttSamples: sttLatencies.length,
            },
            'Call persisted to MongoDB with metrics'
          );

          // Post-call diarization (fire-and-forget)
          if (audioUrl && config.pyannote) {
            processPostCallDiarization(callId, audioUrl, {
              minSpeakers: 1,
              maxSpeakers: 4,
              confidence: true,
            }).catch((error) => {
              logger.error({ error, callId }, 'Post-call diarization failed');
            });
          }
        }
      } catch (error) {
        logger.error({ error, callId }, 'Failed to persist call to MongoDB');
      }

      // Update speaker preferences for returning caller optimization (Phase 2)
      // This learns TTS speed and turn detection preferences over time
      const callDurationSeconds = (Date.now() - callStartTime) / 1000;
      const callMetrics = collectCallMetrics(
        [], // WPM samples not collected in-call (learned from preferences instead)
        hesitationMetrics,
        ttsSpeedState.currentSpeed,
        ttsSpeedState.forcedSpeedMultiplier,
        callDurationSeconds
      );

      await updateSpeakerPreferences(
        callerPhone,
        appointmentVars?.mrn,
        callMetrics,
        callId
      );

      // Update call state in Redis to mark as ended with metrics
      try {
        await updateCallState(callId, {
          status: 'ended',
          endedAt: new Date().toISOString(),
          metadata: {
            ...(callState?.metadata || {}),
            ...metricsData,
          },
        });
        logger.info({ callId, ...metricsData }, 'Call state marked as ended in Redis with metrics');
      } catch (error) {
        logger.error({ error, callId }, 'Failed to update call state on shutdown');
      }

      // Flush Langfuse traces before process exit (following official pattern)
      try {
        await flushLangfuse();
        logger.debug({ callId }, 'Langfuse traces flushed');
      } catch (error) {
        logger.warn({ error, callId }, 'Failed to flush Langfuse traces');
      }
    });

    logger.info({ roomName, callId }, 'Agent connected and ready');
  },
});

// Start process-level heartbeat for supervisor (must start before CLI)
// This sends heartbeats even when no calls are active
// IMPORTANT: Only start heartbeat in the main worker process, NOT in job subprocesses.
// LiveKit Agents spawns subprocesses for handling jobs, and they have their own IPC protocol
// that expects {case: 'initializeResponse'} as the first message. Our heartbeat would break that.
const isJobSubprocess = process.argv[1]?.includes('job_proc');
if (process.send && !isJobSubprocess) {
  const processHeartbeat = setInterval(() => {
    process.send?.({
      type: 'heartbeat',
      timestamp: Date.now(),
      activeCalls: activeCallCount,
      memory: process.memoryUsage().heapUsed,
    });
  }, 5000);

  // Clean up on process exit
  process.on('beforeExit', () => clearInterval(processHeartbeat));
  process.on('SIGTERM', () => clearInterval(processHeartbeat));
  process.on('SIGINT', () => clearInterval(processHeartbeat));

  logger.info('Process-level heartbeat started for supervisor');
}

// Run the agent CLI
logger.info(
  {
    livekitUrl: config.livekit.url,
    apiKey: config.livekit.apiKey.substring(0, 4) + '...',
    llmAdapterType,
    krispEnabled: !!krispOptions,
    krispError: krispLoadError,
  },
  'Starting LiveKit voice agent'
);

// Initialize observability (Langfuse) and send startup alert
(async () => {
  // Initialize Langfuse if configured
  if (process.env.LANGFUSE_SECRET_KEY) {
    const langfuseInitialized = await initLangfuse();
    if (langfuseInitialized) {
      logger.info({ baseUrl: process.env.LANGFUSE_BASE_URL }, 'Langfuse AI observability enabled');
    }
  }

  // Send startup alert after a short delay to allow worker registration
  setTimeout(() => {
    alertAgentStartup('Agent worker started and ready to accept calls', {
      livekitUrl: config.livekit.url,
    });
  }, 3000);
})();

cli.runApp(
  new ServerOptions({
    agent: fileURLToPath(import.meta.url),
    host: '0.0.0.0',
    port: 8081,
    wsURL: config.livekit.url,
    apiKey: config.livekit.apiKey,
    apiSecret: config.livekit.apiSecret,
  })
);

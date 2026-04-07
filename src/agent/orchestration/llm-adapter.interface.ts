/**
 * LLM Adapter Interface
 *
 * Provides an abstraction layer for LLM providers, allowing the agent
 * to swap between different orchestration backends:
 * - LiveKit native (Groq via OpenAI plugin) - no tool calling
 * - Mastra (Claude) - full tool calling support
 *
 * This enables flexibility to use Mastra long-term while supporting
 * LiveKit's native pipeline for voice integration.
 */

import type { ConversationStateMachine } from '../conversation-state.js';
import type { AppointmentVariables } from '../../config/appointment-defaults.js';

/**
 * Tool definition for LLM function calling
 */
export interface LLMTool {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, {
      type: string;
      description: string;
      enum?: string[];
    }>;
    required?: string[];
  };
}

/**
 * Result of a tool call
 */
export interface ToolCallResult {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

/**
 * Streaming response from the LLM
 */
export interface LLMStreamResponse {
  /** Async generator yielding text chunks */
  textStream: AsyncGenerator<string>;
  /** Promise resolving to the complete response text */
  fullResponse: Promise<string>;
  /** Promise resolving to any tool calls made */
  toolCalls: Promise<ToolCallResult[]>;
  /** Whether the call should end after this response */
  shouldEndCall: Promise<boolean>;
}

/**
 * Configuration for the LLM adapter
 */
export interface LLMAdapterConfig {
  /** System prompt for the conversation */
  systemPrompt: string;
  /** Appointment context variables */
  appointmentVariables: AppointmentVariables;
  /** Maximum tokens for response */
  maxTokens?: number;
  /** Temperature for generation */
  temperature?: number;
}

/**
 * LLM Adapter interface - implement this for different LLM backends
 */
export interface ILLMAdapter {
  /** Provider name for logging */
  readonly providerName: string;

  /** Whether this adapter supports tool calling */
  readonly supportsToolCalling: boolean;

  /**
   * Initialize the adapter with configuration
   */
  initialize(config: LLMAdapterConfig): void;

  /**
   * Register tools that the LLM can call
   * No-op for adapters that don't support tool calling
   */
  registerTools(tools: LLMTool[]): void;

  /**
   * Generate a streaming response to a user message
   */
  generateResponse(
    userMessage: string,
    stateMachine: ConversationStateMachine
  ): Promise<LLMStreamResponse>;

  /**
   * Health check for the LLM service
   */
  isHealthy(): Promise<boolean>;

  /**
   * Clean up resources
   */
  dispose(): void;
}

/**
 * Available LLM adapter types
 */
export type LLMAdapterType = 'groq' | 'mastra' | 'anthropic';

/**
 * Factory function type for creating adapters
 */
export type LLMAdapterFactory = (type: LLMAdapterType) => ILLMAdapter;

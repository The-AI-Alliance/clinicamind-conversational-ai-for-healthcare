/**
 * Mastra LLM Adapter
 *
 * Implements the LLM adapter interface using Claude via Anthropic SDK.
 * Provides full tool calling support for appointment confirmation,
 * rescheduling, cancellation, and call termination.
 */

import Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';
import type { ConversationStateMachine } from '../conversation-state.js';
import type {
  ILLMAdapter,
  LLMAdapterConfig,
  LLMStreamResponse,
  LLMTool,
  ToolCallResult,
} from './llm-adapter.interface.js';

const logger = createChildLogger({ module: 'mastra-adapter' });

// Default to Haiku for lower latency, configurable via env
const DEFAULT_MODEL = 'claude-3-5-haiku-20241022';
const getModel = () => process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;

export class MastraLLMAdapter implements ILLMAdapter {
  readonly providerName = 'mastra-claude';
  readonly supportsToolCalling = true;

  private anthropic: Anthropic | null = null;
  private config: LLMAdapterConfig | null = null;
  private tools: LLMTool[] = [];

  private getClient(): Anthropic {
    if (!this.anthropic) {
      const appConfig = getConfig();
      if (!appConfig.anthropic.apiKey) {
        throw new Error('Anthropic API key not configured');
      }
      this.anthropic = new Anthropic({
        apiKey: appConfig.anthropic.apiKey,
      });
    }
    return this.anthropic;
  }

  initialize(config: LLMAdapterConfig): void {
    this.config = config;
    logger.info(
      {
        provider: this.providerName,
        model: getModel(),
        toolCount: this.tools.length,
      },
      'Mastra adapter initialized'
    );
  }

  registerTools(tools: LLMTool[]): void {
    this.tools = tools;
    logger.info(
      { tools: tools.map((t) => t.name) },
      'Tools registered with Mastra adapter'
    );
  }

  async generateResponse(
    userMessage: string,
    stateMachine: ConversationStateMachine
  ): Promise<LLMStreamResponse> {
    if (!this.config) {
      throw new Error('Adapter not initialized - call initialize() first');
    }

    const client = this.getClient();
    const context = stateMachine.getContext();
    const history = stateMachine.getConversationHistory();

    // Build messages from conversation history
    const messages: Anthropic.MessageParam[] = [];
    for (const turn of history.slice(-10)) {
      if (turn.role === 'system') continue;
      messages.push({
        role: turn.role === 'assistant' ? 'assistant' : 'user',
        content: turn.content,
      });
    }
    messages.push({ role: 'user', content: userMessage });

    // Build context prompt
    const contextPrompt = this.buildContextPrompt(context);
    const fullSystemPrompt = `${this.config.systemPrompt}\n\n${contextPrompt}`;

    logger.debug(
      {
        messageCount: messages.length,
        phase: context.phase,
        toolCount: this.tools.length,
      },
      'Generating response with Mastra/Claude'
    );

    // Convert tools to Anthropic format
    const anthropicTools: Anthropic.Tool[] = this.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters as Anthropic.Tool['input_schema'],
    }));

    const streamOptions: Anthropic.MessageStreamParams = {
      model: getModel(),
      max_tokens: this.config.maxTokens ?? 150,
      temperature: this.config.temperature ?? 0.7,
      system: fullSystemPrompt,
      messages,
    };

    if (anthropicTools.length > 0) {
      streamOptions.tools = anthropicTools;
    }

    const stream = client.messages.stream(streamOptions);

    let fullText = '';
    const pendingToolCalls: ToolCallResult[] = [];
    let endCallRequested = false;

    // Text stream generator
    async function* generateText(): AsyncGenerator<string> {
      for await (const event of stream) {
        if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta'
        ) {
          const text = event.delta.text;
          fullText += text;
          yield text;
        }
      }
    }

    // Process tool calls after stream completes
    const toolCallsPromise = (async (): Promise<ToolCallResult[]> => {
      const finalMessage = await stream.finalMessage();

      for (const block of finalMessage.content) {
        if (block.type === 'tool_use') {
          const toolCall: ToolCallResult = {
            name: block.name,
            args: block.input as Record<string, unknown>,
            result: null,
          };

          // Check for end_call tool
          if (block.name === 'end_call') {
            endCallRequested = true;
            toolCall.result = { success: true, message: 'Call will be terminated' };
            logger.info(
              { reason: (block.input as Record<string, unknown>).reason },
              'End call tool invoked'
            );
          }

          pendingToolCalls.push(toolCall);
        }
      }

      return pendingToolCalls;
    })();

    // Full response promise
    const fullResponsePromise = (async (): Promise<string> => {
      // Consume the stream to build full text
      const textGen = generateText();
      for await (const _ of textGen) {
        // Consuming stream
      }
      return fullText;
    })();

    // Should end call promise
    const shouldEndCallPromise = (async (): Promise<boolean> => {
      await toolCallsPromise;
      return endCallRequested;
    })();

    return {
      textStream: generateText(),
      fullResponse: fullResponsePromise,
      toolCalls: toolCallsPromise,
      shouldEndCall: shouldEndCallPromise,
    };
  }

  private buildContextPrompt(context: {
    phase: string;
    patient: { verified: boolean; firstName?: string; lastName?: string };
    appointment: { scheduledAt?: Date; providerName?: string; type?: string };
    intent?: string;
  }): string {
    const parts: string[] = [];

    parts.push(`Current conversation phase: ${context.phase}`);

    if (context.patient.verified) {
      parts.push(
        `Patient: ${context.patient.firstName} ${context.patient.lastName} (verified)`
      );
    } else {
      parts.push('Patient: Not yet verified');
    }

    if (context.appointment.scheduledAt) {
      parts.push(
        `Appointment: ${context.appointment.type} with ${context.appointment.providerName} on ${context.appointment.scheduledAt.toLocaleString()}`
      );
    }

    if (context.intent) {
      parts.push(`Detected intent: ${context.intent}`);
    }

    return parts.join('\n');
  }

  async isHealthy(): Promise<boolean> {
    try {
      const client = this.getClient();
      await client.messages.create({
        model: getModel(),
        max_tokens: 10,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return true;
    } catch (error) {
      logger.error({ error }, 'Mastra/Claude health check failed');
      return false;
    }
  }

  dispose(): void {
    this.anthropic = null;
    this.config = null;
    this.tools = [];
  }
}

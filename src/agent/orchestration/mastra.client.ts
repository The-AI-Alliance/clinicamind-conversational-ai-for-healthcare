import Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';

// Default to Haiku for lower latency, configurable via env
const DEFAULT_MODEL = 'claude-3-5-haiku-20241022';
const getModel = () => process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
import {
  ConversationStateMachine,
  ConversationTurn,
} from '../conversation-state.js';
import { AgentConfig, buildSystemPrompt } from './agent-config.js';
import { getTools, ToolContext, ToolDefinition } from '../tools/index.js';

const logger = createChildLogger({ module: 'mastra-client' });

export interface StreamingResponse {
  textStream: AsyncGenerator<string>;
  fullResponse: Promise<string>;
  toolCalls: Promise<
    Array<{
      name: string;
      args: Record<string, unknown>;
      result: unknown;
    }>
  >;
}

export interface OrchestrationClient {
  generateResponse(
    userMessage: string,
    stateMachine: ConversationStateMachine,
    agentConfig: AgentConfig
  ): Promise<StreamingResponse>;

  isHealthy(): Promise<boolean>;
}

export class MastraOrchestrationClient implements OrchestrationClient {
  private anthropic: Anthropic | null = null;
  private toolContext: ToolContext | null = null;

  setToolContext(context: ToolContext): void {
    this.toolContext = context;
  }

  private getAnthropicClient(): Anthropic {
    if (!this.anthropic) {
      const config = getConfig();
      this.anthropic = new Anthropic({
        apiKey: config.anthropic.apiKey,
      });
    }
    return this.anthropic;
  }

  async generateResponse(
    userMessage: string,
    stateMachine: ConversationStateMachine,
    agentConfig: AgentConfig
  ): Promise<StreamingResponse> {
    const client = this.getAnthropicClient();
    const context = stateMachine.getContext();
    const history = stateMachine.getConversationHistory();

    const systemPrompt = buildSystemPrompt(agentConfig);
    const contextPrompt = this.buildContextPrompt(context);

    const messages = this.formatMessages(history, userMessage);

    logger.debug(
      {
        messageCount: messages.length,
        phase: context.phase,
        intent: context.intent,
      },
      'Generating response'
    );

    const toolDefinitions = this.toolContext ? getTools(this.toolContext) : [];
    const anthropicTools: Anthropic.Tool[] = toolDefinitions.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters as Anthropic.Tool['input_schema'],
    }));

    const pendingToolCalls: Array<{
      name: string;
      args: Record<string, unknown>;
      result: unknown;
    }> = [];

    let fullText = '';

    const streamOptions: Anthropic.MessageStreamParams = {
      model: getModel(),
      max_tokens: agentConfig.constraints.maxResponseTokens,
      system: `${systemPrompt}\n\n${contextPrompt}`,
      messages,
    };

    if (anthropicTools.length > 0) {
      streamOptions.tools = anthropicTools;
    }

    const stream = client.messages.stream(streamOptions);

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

    const textStreamGenerator = generateText();

    const toolCallsPromise = (async () => {
      const finalMessage = await stream.finalMessage();

      for (const block of finalMessage.content) {
        if (block.type === 'tool_use') {
          const tool = toolDefinitions.find((t) => t.name === block.name);
          if (tool) {
            try {
              const result = await tool.execute(
                block.input as Record<string, unknown>
              );
              pendingToolCalls.push({
                name: block.name,
                args: block.input as Record<string, unknown>,
                result,
              });
            } catch (error) {
              logger.error({ error, tool: block.name }, 'Tool execution failed');
              pendingToolCalls.push({
                name: block.name,
                args: block.input as Record<string, unknown>,
                result: { error: String(error) },
              });
            }
          }
        }
      }

      return pendingToolCalls;
    })();

    const fullResponsePromise = (async () => {
      for await (const _ of textStreamGenerator) {
        // Consume the stream
      }
      return fullText;
    })();

    return {
      textStream: generateText(),
      fullResponse: fullResponsePromise,
      toolCalls: toolCallsPromise,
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

  private formatMessages(
    history: ConversationTurn[],
    currentMessage: string
  ): Anthropic.MessageParam[] {
    const messages: Anthropic.MessageParam[] = [];

    for (const turn of history) {
      if (turn.role === 'system') continue;

      messages.push({
        role: turn.role === 'assistant' ? 'assistant' : 'user',
        content: turn.content,
      });
    }

    messages.push({
      role: 'user',
      content: currentMessage,
    });

    return messages;
  }

  async isHealthy(): Promise<boolean> {
    try {
      const client = this.getAnthropicClient();
      await client.messages.create({
        model: getModel(),
        max_tokens: 10,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return true;
    } catch (error) {
      logger.error({ error }, 'Anthropic health check failed');
      return false;
    }
  }
}

let instance: MastraOrchestrationClient | null = null;

export function getOrchestrationClient(): MastraOrchestrationClient {
  if (!instance) {
    instance = new MastraOrchestrationClient();
  }
  return instance;
}

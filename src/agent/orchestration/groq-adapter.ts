/**
 * Groq LLM Adapter
 *
 * Implements the LLM adapter interface using Groq's Llama model.
 * Does NOT support tool calling - uses phrase detection for call termination.
 * Best for low-latency conversational responses.
 */

import Groq from 'groq-sdk';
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

const logger = createChildLogger({ module: 'groq-adapter' });

// Fast model on Groq - Qwen 3 32B for quality + speed
const GROQ_MODEL = 'qwen/qwen3-32b';

// Goodbye phrases that indicate call should end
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

export class GroqLLMAdapter implements ILLMAdapter {
  readonly providerName = 'groq';
  readonly supportsToolCalling = false;

  private groq: Groq | null = null;
  private config: LLMAdapterConfig | null = null;

  private getClient(): Groq {
    if (!this.groq) {
      const appConfig = getConfig();
      this.groq = new Groq({ apiKey: appConfig.groq.apiKey });
    }
    return this.groq;
  }

  initialize(config: LLMAdapterConfig): void {
    this.config = config;
    logger.info(
      {
        provider: this.providerName,
        model: GROQ_MODEL,
      },
      'Groq adapter initialized'
    );
  }

  registerTools(_tools: LLMTool[]): void {
    // Groq doesn't support tool calling - log warning
    logger.warn(
      'Groq adapter does not support tool calling - using phrase detection for call termination'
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
    const history = stateMachine.getConversationHistory();

    // Build messages
    const messages: Array<{
      role: 'system' | 'user' | 'assistant';
      content: string;
    }> = [{ role: 'system', content: this.config.systemPrompt }];

    // Add conversation history (last 6 turns)
    for (const turn of history.slice(-6)) {
      if (turn.role === 'system') continue;
      messages.push({
        role: turn.role as 'user' | 'assistant',
        content: turn.content,
      });
    }

    messages.push({ role: 'user', content: userMessage });

    logger.debug({ messageCount: messages.length }, 'Generating response with Groq');

    const startTime = Date.now();
    let fullText = '';
    let firstTokenTime: number | null = null;

    const stream = await client.chat.completions.create({
      model: GROQ_MODEL,
      messages,
      stream: true,
      max_tokens: this.config.maxTokens ?? 100,
      temperature: this.config.temperature ?? 0.7,
    });

    // Text stream generator
    async function* generateText(): AsyncGenerator<string> {
      for await (const chunk of stream) {
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          if (firstTokenTime === null) {
            firstTokenTime = Date.now();
            logger.info({ ttfb: firstTokenTime - startTime }, 'Groq first token');
          }
          fullText += content;
          yield content;
        }
      }
      logger.info(
        {
          totalTime: Date.now() - startTime,
          responseLength: fullText.length,
        },
        'Groq response complete'
      );
    }

    // Full response promise
    const fullResponsePromise = (async (): Promise<string> => {
      const textGen = generateText();
      for await (const _ of textGen) {
        // Consuming stream
      }
      return fullText;
    })();

    // Detect goodbye phrases in response
    const shouldEndCallPromise = (async (): Promise<boolean> => {
      const text = await fullResponsePromise;
      const lowerText = text.toLowerCase();

      const hasGoodbye = GOODBYE_PHRASES.some((phrase) =>
        lowerText.includes(phrase)
      );

      if (hasGoodbye) {
        logger.info({ text: text.substring(0, 100) }, 'Goodbye phrase detected');
      }

      return hasGoodbye && lowerText.includes('goodbye');
    })();

    // No tool calls with Groq
    const toolCallsPromise = Promise.resolve<ToolCallResult[]>([]);

    return {
      textStream: generateText(),
      fullResponse: fullResponsePromise,
      toolCalls: toolCallsPromise,
      shouldEndCall: shouldEndCallPromise,
    };
  }

  async isHealthy(): Promise<boolean> {
    try {
      const client = this.getClient();
      await client.chat.completions.create({
        model: GROQ_MODEL,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 5,
      });
      return true;
    } catch (error) {
      logger.error({ error }, 'Groq health check failed');
      return false;
    }
  }

  dispose(): void {
    this.groq = null;
    this.config = null;
  }
}

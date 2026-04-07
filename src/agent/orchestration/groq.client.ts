/**
 * Groq client for fast Qwen inference
 * Used for simple conversational responses where latency matters
 */

import Groq from 'groq-sdk';
import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';
import type { ConversationStateMachine } from '../conversation-state.js';

const logger = createChildLogger({ module: 'groq-client' });

// Fast model on Groq - Qwen 3 32B for quality + speed
const GROQ_MODEL = 'qwen/qwen3-32b';

let groqClient: Groq | null = null;

function getGroqClient(): Groq {
  if (!groqClient) {
    const config = getConfig();
    groqClient = new Groq({ apiKey: config.groq.apiKey });
  }
  return groqClient;
}

export interface GroqResponse {
  text: string;
  textStream: AsyncIterable<string>;
}

/**
 * Health check for Groq API
 */
export async function isGroqHealthy(): Promise<boolean> {
  try {
    const client = getGroqClient();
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

export async function generateQuickResponse(
  userMessage: string,
  stateMachine: ConversationStateMachine,
  systemPrompt: string
): Promise<GroqResponse> {
  const client = getGroqClient();

  // Build messages from conversation history
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];

  // Add conversation history
  const history = stateMachine.getConversationHistory();
  for (const turn of history.slice(-6)) { // Last 6 turns for context
    messages.push({
      role: turn.role as 'user' | 'assistant',
      content: turn.content,
    });
  }

  // Add current message
  messages.push({ role: 'user', content: userMessage });

  logger.debug({ messageCount: messages.length }, 'Sending to Groq/Qwen');

  const startTime = Date.now();

  const stream = await client.chat.completions.create({
    model: GROQ_MODEL,
    messages,
    stream: true,
    max_tokens: 100, // Very short for voice - 1-2 sentences max
    temperature: 0.7,
  });

  let fullText = '';
  let firstTokenTime: number | null = null;

  async function* textGenerator(): AsyncGenerator<string> {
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
    logger.info({
      totalTime: Date.now() - startTime,
      responseLength: fullText.length
    }, 'Groq response complete');
  }

  return {
    text: '', // Will be populated as stream is consumed
    textStream: textGenerator(),
  };
}

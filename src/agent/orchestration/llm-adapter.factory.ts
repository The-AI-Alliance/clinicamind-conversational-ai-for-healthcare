/**
 * LLM Adapter Factory
 *
 * Creates the appropriate LLM adapter based on configuration.
 * Allows swapping between Groq (fast, no tools) and Mastra/Claude (tools).
 */

import { getConfig } from '../../config/config.js';
import { createChildLogger } from '../../observability/logger.js';
import type { ILLMAdapter, LLMAdapterType } from './llm-adapter.interface.js';
export type { LLMAdapterType } from './llm-adapter.interface.js';
import { GroqLLMAdapter } from './groq-adapter.js';
import { MastraLLMAdapter } from './mastra-adapter.js';

const logger = createChildLogger({ module: 'llm-adapter-factory' });

/**
 * Get the configured LLM adapter type
 * Defaults to 'groq' for backward compatibility
 */
export function getConfiguredAdapterType(): LLMAdapterType {
  // Check environment variable first
  const envAdapter = process.env.LLM_ADAPTER?.toLowerCase();
  if (envAdapter === 'mastra' || envAdapter === 'anthropic' || envAdapter === 'claude') {
    return 'mastra';
  }
  if (envAdapter === 'groq') {
    return 'groq';
  }

  // Check if Anthropic API key is configured (prefer Mastra if available)
  const config = getConfig();
  if (config.anthropic.apiKey) {
    return 'mastra';
  }

  // Default to Groq
  return 'groq';
}

/**
 * Create an LLM adapter instance
 */
export function createLLMAdapter(type?: LLMAdapterType): ILLMAdapter {
  const adapterType = type ?? getConfiguredAdapterType();

  logger.info({ adapterType }, 'Creating LLM adapter');

  switch (adapterType) {
    case 'mastra':
    case 'anthropic':
      return new MastraLLMAdapter();

    case 'groq':
    default:
      return new GroqLLMAdapter();
  }
}

/**
 * Singleton adapter instance
 */
let adapterInstance: ILLMAdapter | null = null;

/**
 * Get or create the singleton LLM adapter
 */
export function getLLMAdapter(): ILLMAdapter {
  if (!adapterInstance) {
    adapterInstance = createLLMAdapter();
  }
  return adapterInstance;
}

/**
 * Reset the singleton adapter (for testing)
 */
export function resetLLMAdapter(): void {
  if (adapterInstance) {
    adapterInstance.dispose();
    adapterInstance = null;
  }
}

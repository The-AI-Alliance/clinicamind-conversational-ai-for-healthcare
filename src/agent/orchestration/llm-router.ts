/**
 * Simple LLM router - decides between fast (Qwen) and thorough (Claude)
 *
 * Routing strategy:
 * - Clinical/medical keywords → Claude (needs reasoning)
 * - Complex multi-step tasks → Claude
 * - Simple conversation → Qwen (fast)
 */

import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'llm-router' });

export type LLMChoice = 'qwen' | 'claude';

// Keywords that indicate clinical/medical content requiring Claude's reasoning
const CLINICAL_KEYWORDS = [
  // Medical conditions
  'symptom', 'symptoms', 'diagnosis', 'condition', 'disease', 'medication',
  'medicine', 'prescription', 'dosage', 'side effect', 'allergy', 'allergic',
  'treatment', 'therapy', 'surgery', 'procedure', 'test result', 'lab',

  // Clinical questions
  'should i take', 'is it safe', 'can i mix', 'interact with',
  'pregnant', 'breastfeeding', 'child', 'elderly',

  // Urgency
  'emergency', 'urgent', 'severe', 'serious', 'bleeding', 'chest pain',
  'breathing', 'unconscious', 'seizure',

  // History
  'medical history', 'family history', 'chronic', 'diabetes', 'heart',
  'blood pressure', 'cancer', 'asthma',
];

// Keywords indicating complex multi-step tasks
const COMPLEX_TASK_KEYWORDS = [
  'explain', 'why', 'how does', 'what happens if',
  'compare', 'difference between', 'recommend',
  'multiple', 'several', 'all my', 'history of',
];

// Simple conversational patterns → Qwen
const SIMPLE_PATTERNS = [
  // Scheduling
  /schedul|appointment|book|cancel|reschedul|availab/i,
  // Greetings
  /^(hi|hello|hey|good morning|good afternoon)/i,
  // Confirmations
  /^(yes|no|okay|ok|sure|thanks|thank you|bye|goodbye)/i,
  // Time-related
  /what time|when is|next available|tomorrow|today|this week/i,
  // Basic info
  /address|location|phone number|hours|open|close/i,
];

export function routeToLLM(userMessage: string): LLMChoice {
  const lowerMessage = userMessage.toLowerCase();

  // Check for clinical keywords first - these need Claude
  for (const keyword of CLINICAL_KEYWORDS) {
    if (lowerMessage.includes(keyword)) {
      logger.debug({ keyword, message: userMessage.substring(0, 50) }, 'Routing to Claude (clinical)');
      return 'claude';
    }
  }

  // Check for complex task keywords
  for (const keyword of COMPLEX_TASK_KEYWORDS) {
    if (lowerMessage.includes(keyword)) {
      logger.debug({ keyword, message: userMessage.substring(0, 50) }, 'Routing to Claude (complex)');
      return 'claude';
    }
  }

  // Check for simple patterns - these can use Qwen
  for (const pattern of SIMPLE_PATTERNS) {
    if (pattern.test(userMessage)) {
      logger.debug({ message: userMessage.substring(0, 50) }, 'Routing to Qwen (simple)');
      return 'qwen';
    }
  }

  // Default to Qwen for unmatched - voice needs speed
  // Can always escalate if response needs more depth
  logger.debug({ message: userMessage.substring(0, 50) }, 'Routing to Qwen (default)');
  return 'qwen';
}

/**
 * Check if a response from Qwen needs Claude follow-up
 * (e.g., if Qwen says "I'm not sure" or response seems inadequate)
 */
export function needsClaudeFollowup(qwenResponse: string): boolean {
  const lowerResponse = qwenResponse.toLowerCase();

  const uncertaintyIndicators = [
    "i'm not sure",
    "i don't know",
    "you should consult",
    "speak to a doctor",
    "i cannot provide medical",
    "beyond my ability",
    "i'm unable to",
  ];

  for (const indicator of uncertaintyIndicators) {
    if (lowerResponse.includes(indicator)) {
      return true;
    }
  }

  return false;
}

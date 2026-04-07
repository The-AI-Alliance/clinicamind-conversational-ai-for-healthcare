/**
 * Hesitation Detector for Adaptive Turn Detection
 *
 * Phase 1 of Adaptive Turn Detection Plan.
 *
 * Detects verbal hesitation patterns in real-time to prevent premature
 * agent responses when the user is thinking. When a thinking phrase is
 * detected, the caller should call session.clearUserTurn() to cancel
 * any pending response.
 *
 * Thinking phrases include:
 * - Explicit time requests: "let me think", "one moment", "hold on"
 * - Calendar/checking: "let me check", "looking at my schedule"
 * - Hesitation markers: "um...", "hmm...", trailing "..."
 *
 * @example
 * ```typescript
 * const detector = new HesitationDetector();
 * detector.setCallId(callId);
 *
 * session.on(UserInputTranscribed, (ev) => {
 *   const result = detector.analyze(ev.transcript, ev.isFinal);
 *   if (result.intent === 'thinking') {
 *     session.clearUserTurn();
 *   }
 * });
 * ```
 */

import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'hesitation-detector' });

/**
 * Thinking phrases that indicate the user needs time.
 * Ordered roughly by confidence/specificity.
 */
const THINKING_PHRASES = [
  // Explicit requests for time (high confidence)
  'let me think',
  'let me see',
  'one moment',
  'one second',
  'hold on',
  'just a moment',
  'just a second',
  'give me a moment',
  'give me a second',
  'wait a moment',
  'wait a second',

  // Calendar/checking phrases (high confidence)
  'let me check',
  'let me look',
  'checking my calendar',
  'looking at my schedule',
  'i need to check',
  'let me find',

  // Deliberation phrases (medium confidence)
  'i need to think',
  'i have to think',
  "i'm thinking",
  'thinking about it',
];

/**
 * Filler words that indicate hesitation when combined with pauses.
 * These alone don't trigger 'thinking', but contribute to 'uncertain'.
 */
const FILLER_WORDS = ['um', 'uh', 'er', 'hmm', 'erm', 'ah'];

/**
 * Trailing patterns that suggest incomplete thought.
 */
const TRAILING_PATTERNS = [
  /\.\.\.\s*$/,      // "I think..."
  /\.\.\s*$/,        // "So.."
  /,\s*$/,           // "Well,"
  /\s+so\s*$/i,      // "...so"
  /\s+and\s*$/i,     // "...and"
  /\s+but\s*$/i,     // "...but"
];

export type HesitationIntent = 'thinking' | 'uncertain' | 'done';

/**
 * Classification of a caller's hesitation pattern across the call.
 * - 'habitual_filler': Mostly "um", "uh", "like" — verbal tics, not processing delays
 * - 'cognitive': Mostly thinking phrases and long silences — word-finding difficulty
 * - 'mixed': Roughly balanced between fillers and cognitive hesitations
 * - 'none': Too few hesitation events to classify (< 2 total)
 */
export type HesitationType = 'habitual_filler' | 'cognitive' | 'mixed' | 'none';

export interface HesitationResult {
  /**
   * The detected intent:
   * - 'thinking': High confidence user needs time, should clearUserTurn()
   * - 'uncertain': May need time, consider adding response delay
   * - 'done': Normal turn end, proceed with response
   */
  intent: HesitationIntent;

  /**
   * The phrase or pattern that triggered the detection (if any)
   */
  trigger?: string;

  /**
   * Confidence score 0-1
   */
  confidence: number;
}

export interface HesitationMetrics {
  /**
   * Total thinking phrases detected this call
   */
  thinkingPhrasesDetected: number;

  /**
   * Total times clearUserTurn was triggered
   */
  turnsCleared: number;

  /**
   * Filler words detected
   */
  fillerWordsDetected: number;

  /**
   * Trailing patterns detected
   */
  trailingPatternsDetected: number;

  /**
   * Classification of hesitation pattern for this call.
   * Derived from the ratio of filler words to thinking phrases.
   */
  hesitationType: HesitationType;

  /**
   * Ratio of filler words to total hesitation events (0-1).
   * fillerWordsDetected / (fillerWordsDetected + thinkingPhrasesDetected)
   * Undefined when total hesitations < 2.
   */
  fillerToThinkingRatio?: number;
}

export interface HesitationDetectorConfig {
  /**
   * Minimum word count to consider for trailing pattern detection.
   * Very short utterances are more likely to be incomplete.
   * Default: 2
   */
  minWordsForTrailing: number;

  /**
   * Whether to detect filler words (um, uh, etc.)
   * Default: true
   */
  detectFillers: boolean;

  /**
   * Whether to detect trailing patterns (..., ending with "so", etc.)
   * Default: true
   */
  detectTrailing: boolean;
}

/** Raw counters accumulated during a call (before classification) */
type HesitationCounters = Omit<HesitationMetrics, 'hesitationType' | 'fillerToThinkingRatio'>;

export class HesitationDetector {
  private config: HesitationDetectorConfig;
  private callId: string = '';
  private metrics: HesitationCounters = {
    thinkingPhrasesDetected: 0,
    turnsCleared: 0,
    fillerWordsDetected: 0,
    trailingPatternsDetected: 0,
  };

  constructor(config: Partial<HesitationDetectorConfig> = {}) {
    this.config = {
      minWordsForTrailing: config.minWordsForTrailing ?? 2,
      detectFillers: config.detectFillers ?? true,
      detectTrailing: config.detectTrailing ?? true,
    };
  }

  /**
   * Set call ID for logging context
   */
  setCallId(callId: string): void {
    this.callId = callId;
  }

  /**
   * Analyze transcript for hesitation patterns.
   *
   * @param transcript The transcript text to analyze
   * @param isFinal Whether this is a final transcript (vs interim)
   * @returns HesitationResult with intent, trigger, and confidence
   */
  analyze(transcript: string, isFinal: boolean): HesitationResult {
    const lower = transcript.toLowerCase().trim();

    // 1. Check for explicit thinking phrases (highest confidence)
    for (const phrase of THINKING_PHRASES) {
      if (lower.includes(phrase)) {
        this.metrics.thinkingPhrasesDetected++;
        logger.info({
          callId: this.callId,
          phrase,
          transcript: transcript.substring(0, 50),
        }, 'Thinking phrase detected');

        return {
          intent: 'thinking',
          trigger: phrase,
          confidence: 0.95,
        };
      }
    }

    // 2. Check for trailing patterns (medium confidence, only on non-final)
    if (this.config.detectTrailing && !isFinal) {
      const words = transcript.trim().split(/\s+/);
      if (words.length >= this.config.minWordsForTrailing) {
        for (const pattern of TRAILING_PATTERNS) {
          if (pattern.test(transcript)) {
            this.metrics.trailingPatternsDetected++;
            logger.debug({
              callId: this.callId,
              pattern: pattern.toString(),
              transcript: transcript.substring(0, 50),
            }, 'Trailing pattern detected');

            return {
              intent: 'uncertain',
              trigger: 'trailing_pattern',
              confidence: 0.6,
            };
          }
        }
      }
    }

    // 3. Check for filler words at end of non-final transcript
    if (this.config.detectFillers && !isFinal) {
      const words = lower.split(/\s+/).filter(w => w.length > 0);
      const lastWord = words[words.length - 1];
      if (lastWord && FILLER_WORDS.includes(lastWord)) {
        this.metrics.fillerWordsDetected++;
        logger.debug({
          callId: this.callId,
          fillerWord: lastWord,
          transcript: transcript.substring(0, 50),
        }, 'Filler word detected at end');

        return {
          intent: 'uncertain',
          trigger: lastWord,
          confidence: 0.5,
        };
      }
    }

    // 4. No hesitation detected
    return {
      intent: 'done',
      confidence: 1.0,
    };
  }

  /**
   * Record that a turn was cleared due to hesitation detection.
   * Call this after calling session.clearUserTurn().
   */
  recordTurnCleared(): void {
    this.metrics.turnsCleared++;
    logger.info({
      callId: this.callId,
      totalCleared: this.metrics.turnsCleared,
    }, 'Turn cleared due to hesitation');
  }

  /**
   * Classify the caller's hesitation pattern based on accumulated metrics.
   *
   * Uses the ratio of filler words to total hesitation events:
   * - fillerRatio > 0.7 → habitual_filler (teenager "um" pattern)
   * - fillerRatio < 0.3 → cognitive (elderly word-finding pattern)
   * - else → mixed
   * - total < 2 → none (insufficient data)
   */
  classifyHesitationType(): { type: HesitationType; fillerRatio?: number } {
    const total = this.metrics.fillerWordsDetected + this.metrics.thinkingPhrasesDetected;

    if (total < 2) {
      return { type: 'none' };
    }

    const fillerRatio = this.metrics.fillerWordsDetected / total;

    let type: HesitationType;
    if (fillerRatio > 0.7) {
      type = 'habitual_filler';
    } else if (fillerRatio < 0.3) {
      type = 'cognitive';
    } else {
      type = 'mixed';
    }

    logger.debug({
      callId: this.callId,
      fillerRatio: fillerRatio.toFixed(2),
      fillerWords: this.metrics.fillerWordsDetected,
      thinkingPhrases: this.metrics.thinkingPhrasesDetected,
      hesitationType: type,
    }, 'Hesitation type classified');

    return { type, fillerRatio };
  }

  /**
   * Get accumulated metrics for this call, including hesitation classification.
   */
  getMetrics(): HesitationMetrics {
    const { type, fillerRatio } = this.classifyHesitationType();
    return {
      ...this.metrics,
      hesitationType: type,
      fillerToThinkingRatio: fillerRatio,
    };
  }

  /**
   * Reset metrics (e.g., for a new call)
   */
  resetMetrics(): void {
    this.metrics = {
      thinkingPhrasesDetected: 0,
      turnsCleared: 0,
      fillerWordsDetected: 0,
      trailingPatternsDetected: 0,
    } satisfies HesitationCounters;
  }
}

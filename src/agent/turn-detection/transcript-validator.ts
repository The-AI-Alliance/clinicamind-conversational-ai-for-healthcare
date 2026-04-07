/**
 * Transcript Validator for Turn Detection
 *
 * Implements Revolut's Lesson #2: Wait for transcript before committing turn.
 * This ensures we don't commit a turn end prematurely when the turn detector
 * fires before the transcript has been received from STT.
 *
 * Flow:
 * 1. Turn detector says "end of turn" based on VAD/acoustic signals
 * 2. If transcript is available and valid, commit immediately
 * 3. If transcript is too short/missing, wait up to transcriptTimeoutMs
 * 4. After timeout, commit anyway (fallback for edge cases)
 */

import { EventEmitter } from 'events';
import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'transcript-validator' });

export interface TranscriptValidatorConfig {
  /**
   * Minimum characters required before committing turn.
   * Helps filter out noise/very short utterances.
   * Default: 3
   */
  minTranscriptLength: number;

  /**
   * Maximum time to wait for transcript after turn detector says "end".
   * Prevents indefinite waiting if STT is slow.
   * Default: 500ms
   */
  transcriptTimeoutMs: number;
}

export interface TranscriptValidatorEvents {
  /**
   * Emitted when a turn is committed with validated transcript.
   * @param transcript The validated transcript text
   */
  turnCommitted: (transcript: string) => void;
}

export class TranscriptValidator extends EventEmitter {
  private config: TranscriptValidatorConfig;
  private pendingTurnEnd: boolean = false;
  private lastTranscript: string = '';
  private turnEndTimeout: NodeJS.Timeout | null = null;
  private callId: string = '';

  constructor(config: Partial<TranscriptValidatorConfig> = {}) {
    super();
    this.config = {
      minTranscriptLength: config.minTranscriptLength ?? 3,
      transcriptTimeoutMs: config.transcriptTimeoutMs ?? 500,
    };
  }

  /**
   * Set call ID for logging context
   */
  setCallId(callId: string): void {
    this.callId = callId;
  }

  /**
   * Called when turn detector indicates end of turn.
   * If transcript is ready and valid, commits immediately.
   * Otherwise waits for transcript to arrive.
   */
  onTurnDetectorEnd(): void {
    const transcriptLength = this.lastTranscript.trim().length;

    if (transcriptLength >= this.config.minTranscriptLength) {
      // Transcript already available, commit immediately
      logger.debug({
        callId: this.callId,
        transcriptLength,
        transcript: this.lastTranscript.substring(0, 50),
      }, 'Transcript ready at turn end - committing immediately');
      this.commitTurn();
    } else {
      // Wait for transcript to arrive
      this.pendingTurnEnd = true;
      logger.debug({
        callId: this.callId,
        transcriptLength,
        minRequired: this.config.minTranscriptLength,
        timeoutMs: this.config.transcriptTimeoutMs,
      }, 'Transcript not ready - waiting for transcript');

      this.turnEndTimeout = setTimeout(() => {
        // Fallback: commit even with short/no transcript
        logger.warn({
          callId: this.callId,
          transcriptLength,
          transcript: this.lastTranscript.substring(0, 50),
        }, 'Transcript timeout reached - committing with available transcript');
        this.commitTurn();
      }, this.config.transcriptTimeoutMs);
    }
  }

  /**
   * Called when new transcript arrives from STT.
   * If turn end was pending and transcript is now valid, commits turn.
   */
  onTranscript(transcript: string, isFinal: boolean): void {
    this.lastTranscript = transcript;

    if (this.pendingTurnEnd && transcript.trim().length >= this.config.minTranscriptLength) {
      logger.debug({
        callId: this.callId,
        isFinal,
        transcriptLength: transcript.length,
      }, 'Valid transcript received while turn end pending - committing');
      this.commitTurn();
    }
  }

  /**
   * Reset state for new turn. Called when user starts speaking again.
   */
  onUserSpeechStart(): void {
    this.pendingTurnEnd = false;
    this.lastTranscript = '';
    if (this.turnEndTimeout) {
      clearTimeout(this.turnEndTimeout);
      this.turnEndTimeout = null;
    }
  }

  /**
   * Get current state for debugging
   */
  getState(): { pendingTurnEnd: boolean; lastTranscript: string } {
    return {
      pendingTurnEnd: this.pendingTurnEnd,
      lastTranscript: this.lastTranscript,
    };
  }

  /**
   * Cleanup resources
   */
  dispose(): void {
    if (this.turnEndTimeout) {
      clearTimeout(this.turnEndTimeout);
      this.turnEndTimeout = null;
    }
    this.removeAllListeners();
  }

  private commitTurn(): void {
    if (this.turnEndTimeout) {
      clearTimeout(this.turnEndTimeout);
      this.turnEndTimeout = null;
    }
    this.pendingTurnEnd = false;

    const transcript = this.lastTranscript;
    this.emit('turnCommitted', transcript);

    logger.debug({
      callId: this.callId,
      transcript: transcript.substring(0, 100),
    }, 'Turn committed');
  }
}

// Type-safe event emitter overloads
export declare interface TranscriptValidator {
  on<K extends keyof TranscriptValidatorEvents>(
    event: K,
    listener: TranscriptValidatorEvents[K]
  ): this;
  emit<K extends keyof TranscriptValidatorEvents>(
    event: K,
    ...args: Parameters<TranscriptValidatorEvents[K]>
  ): boolean;
}

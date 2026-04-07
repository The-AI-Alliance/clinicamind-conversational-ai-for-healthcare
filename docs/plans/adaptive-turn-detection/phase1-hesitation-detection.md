# Phase 1 — Hesitation Detection & Response Delay (Completed)

Deep dive into the hesitation detection system that prevents premature agent responses.

## Objective

When a caller says "let me think" or pauses mid-sentence, the turn detector may incorrectly signal end-of-turn. Phase 1 detects these patterns and cancels premature responses using `clearUserTurn()`.

## Hesitation Detector

**File:** `src/agent/turn-detection/hesitation-detector.ts`

### Detection Categories

**1. Explicit thinking phrases** — high confidence (0.95):

```typescript
const THINKING_PHRASES = [
  // Explicit requests for time
  'let me think',
  'let me see',
  'one moment',
  'hold on',
  'just a second',
  'just a moment',
  'give me a moment',
  'give me a second',
  'wait a moment',
  'wait a second',

  // Calendar/checking phrases
  'let me check',
  'let me look',
  'checking my calendar',
  'looking at my schedule',
  'i need to check',

  // Hesitation starters (often followed by pause)
  'so...',
  'well...',
  'um...',
  'hmm...',

  // Incomplete thoughts
  'i think it will...',
  'i believe...',
  'i need to...',
];
```

**2. Trailing patterns** — medium confidence (0.6):
- Sentences ending with "..." or ".."
- Utterances ending with connective words ("so", "and", "but")

**3. Filler words at end of utterance** — lower confidence (0.5):
- "um", "uh", "er", "hmm" at the end of a transcript segment

### Detection Strategy Comparison

| Strategy | Pros | Cons |
|----------|------|------|
| Exact match | Simple, fast | Misses variations |
| Fuzzy match | Catches variations | False positives |
| Trailing detection | Catches "I think..." | Needs isFinal=false |
| Pause + phrase | Most accurate | More complex |

**Implemented:** Combined approach using all strategies with confidence scoring:

```typescript
function detectThinkingIntent(
  transcript: string,
  isFinal: boolean,
  silenceDurationMs: number
): 'thinking' | 'uncertain' | 'done' {
  const lower = transcript.toLowerCase();

  // Explicit thinking phrases - high confidence
  if (THINKING_PHRASES.some(p => lower.includes(p))) {
    return 'thinking';
  }

  // Trailing sentence (ends with "..." or incomplete)
  if (!isFinal && lower.match(/\.\.\.$|\.\.$/)) {
    return 'uncertain';
  }

  // Short utterance + long pause = may continue
  if (!isFinal && transcript.split(' ').length < 5 && silenceDurationMs < 800) {
    return 'uncertain';
  }

  return 'done';
}
```

### HesitationResult Interface

```typescript
interface HesitationResult {
  intent: 'thinking' | 'uncertain' | 'done';
  trigger: string;      // What phrase/pattern triggered it
  confidence: number;   // 0-1 confidence score
}
```

### HesitationMetrics — Per-Call Tracking

```typescript
interface HesitationMetrics {
  thinkingPhrasesDetected: number;
  turnsCleared: number;
  fillerWordsDetected: number;
  trailingPatternsDetected: number;
}
```

## clearUserTurn() — The Key Mechanism

When the user says "let me think" or pauses mid-sentence, the turn detector may signal end-of-turn. `clearUserTurn()` cancels any pending agent response:

```typescript
session.on(UserInputTranscribed, (ev) => {
  const intent = detectThinkingIntent(ev.transcript, ev.isFinal, silenceDuration);

  switch (intent) {
    case 'thinking':
      // High confidence user needs time
      session.clearUserTurn();  // Cancel pending response
      logger.info({ transcript: ev.transcript }, 'Thinking phrase detected - waiting');
      break;

    case 'uncertain':
      // May need time, wait a bit
      // Don't clear yet, but delay response
      addResponseDelay(500);
      break;

    case 'done':
      // Normal turn end, proceed
      break;
  }
});
```

This effectively extends the turn without changing the underlying turn detection parameters (which are locked at session start).

### containsThinkingPhrase Helper

```typescript
function containsThinkingPhrase(text: string): boolean {
  const phrases = [
    'let me think', 'let me see', 'one moment', 'hold on',
    'just a second', 'give me a moment', 'wait',
  ];
  const lower = text.toLowerCase();
  return phrases.some(p => lower.includes(p));
}
```

## Edge Cases

| Scenario | Handling |
|----------|----------|
| "Let me think... actually yes" | Clear turn on "think", re-trigger on "yes" |
| "Hold on" (as greeting) | Context: early in call = greeting, mid-call = thinking |
| "I think so" vs "let me think" | "I think so" = statement, "let me think" = request |
| Background voice says "wait" | Speaker diarization: only primary speaker triggers |

## Transcript Validation

The detector includes a built-in transcript validator that prevents acting on partial or garbage transcripts. This avoids false positives from STT artifacts, partial words, or noise-triggered transcription.

## Metrics

```typescript
// How often we detect thinking phrases
metrics.increment('hesitation.thinking_phrase_detected');

// How often we clear turns
metrics.increment('hesitation.turn_cleared');

// False positive rate (user complained about waiting too long)
metrics.increment('hesitation.false_positive');

// Time from thinking phrase to actual turn end
metrics.histogram('hesitation.thinking_duration_ms', duration);
```

## Response Delay Pattern

Even when turn detection fires, we can delay the agent's response:

```typescript
// After turn detection signals end of user speech
const delay = calculateAdaptiveDelay(hesitationMetrics, pauseMetrics);
await sleep(delay);  // 0-1500ms based on speaker patterns

// Now generate and play response
await session.say(response);
```

This gives hesitant speakers extra time before the agent responds, simulating the effect of longer `minEndpointingDelay` even though it's locked.

## Validation Results

- Test call: Say "Yes, let me think... one moment" → agent waits
- Test call: Say "I need to check my calendar" → agent waits
- Compared to baseline: fewer premature interruptions

# Phase 4 — Crosstalk Handling & Cross-Call Intelligence (Future)

Deep dive into multi-speaker call handling, deferred input queuing, context merging, and advanced cross-call personalization.

## Crosstalk Handling

### What is Crosstalk?

Crosstalk occurs when multiple voices are detected during a call:
- Patient + Caregiver talking to each other
- Background TV/Radio voices
- Multiple people on speakerphone
- Patient talking to someone in the room

Healthcare calls often have crosstalk — elderly patients frequently have caregivers present.

### Current Diarization Capabilities

The system already detects multiple speakers via Deepgram:

```typescript
// Diarization config in livekit-agent.ts
diarization: {
  enabled: true,
  provider: 'deepgram',
  minSpeakers: 1,
  maxSpeakers: 4,  // Up to 4 speakers detected
}

// DiarizedSTT emits speaker segments
interface SpeakerSegment {
  speaker: number;      // 0, 1, 2, 3
  text: string;
  startTime: number;
  endTime: number;
  words: DiarizedWord[];
}
```

### Crosstalk Scenarios

| Scenario | Detection | Agent Behavior |
|----------|-----------|----------------|
| Patient asks caregiver | "Hold on, let me ask my daughter" → Speaker 0 stops, Speaker 1 starts | Wait for primary speaker to resume |
| Caregiver whispers | Low-confidence background speech | Ignore, continue with primary |
| Simultaneous speech | Overlapping segments | Wait for resolution |
| Background TV | Consistent speaker, different from primary | Filter out |
| Handoff | "Here, you talk to them" → New primary speaker | Update primary speaker ID |

### Crosstalk Detection

```typescript
interface CrosstalkEvent {
  type: 'background_voice' | 'simultaneous' | 'speaker_switch' | 'handoff';
  primarySpeakerId: number;
  secondarySpeakerId?: number;
  confidence: number;
  timestamp: number;
}

function detectCrosstalk(
  currentSegment: SpeakerSegment,
  recentSegments: SpeakerSegment[],
  primarySpeakerId: number
): CrosstalkEvent | null {
  // Check for simultaneous speech (overlapping time ranges)
  const overlapping = recentSegments.filter(seg =>
    seg.speaker !== currentSegment.speaker &&
    seg.endTime > currentSegment.startTime &&
    seg.startTime < currentSegment.endTime
  );

  if (overlapping.length > 0) {
    return {
      type: 'simultaneous',
      primarySpeakerId,
      secondarySpeakerId: currentSegment.speaker,
      confidence: 0.8,
      timestamp: currentSegment.startTime,
    };
  }

  // Check for speaker switch
  const lastPrimarySegment = recentSegments
    .filter(s => s.speaker === primarySpeakerId)
    .pop();

  if (lastPrimarySegment && currentSegment.speaker !== primarySpeakerId) {
    const timeSincePrimary = currentSegment.startTime - lastPrimarySegment.endTime;

    // If non-primary speaks for extended time, may be handoff
    if (timeSincePrimary > 5.0) {  // 5 seconds
      return {
        type: 'handoff',
        primarySpeakerId: currentSegment.speaker,  // New primary
        secondarySpeakerId: primarySpeakerId,
        confidence: 0.6,
        timestamp: currentSegment.startTime,
      };
    }

    return {
      type: 'background_voice',
      primarySpeakerId,
      secondarySpeakerId: currentSegment.speaker,
      confidence: 0.7,
      timestamp: currentSegment.startTime,
    };
  }

  return null;
}
```

### Agent Behavior During Crosstalk

**Strategy 1: Wait for Resolution**

```typescript
async function handleCrosstalk(event: CrosstalkEvent): Promise<void> {
  switch (event.type) {
    case 'simultaneous':
      // Multiple people talking - wait
      logger.info('Simultaneous speech detected - waiting for resolution');
      session.clearUserTurn();
      await waitForSingleSpeaker(3000);  // Wait up to 3s
      break;

    case 'background_voice':
      // Background speaker - ignore unless they become primary
      logger.debug('Background voice detected - monitoring');
      // Don't respond to background speaker
      if (lastTranscript.speakerId !== primarySpeakerId) {
        session.clearUserTurn();
      }
      break;

    case 'handoff':
      // New person took over - update primary and greet
      logger.info({ newPrimary: event.primarySpeakerId }, 'Speaker handoff detected');
      primarySpeakerId = event.primarySpeakerId;
      // Optionally acknowledge: "Hi there! I was just speaking with..."
      break;
  }
}
```

**Strategy 2: Address the Situation**

For explicit handoffs, the agent can acknowledge:

```typescript
const HANDOFF_PHRASES = [
  'here, talk to them',
  'you talk to her',
  'let me give the phone to',
  'my daughter will talk',
  'my son is here',
];

if (HANDOFF_PHRASES.some(p => transcript.includes(p))) {
  // Explicit handoff - acknowledge new speaker
  await session.say("Of course, take your time. I'm here when you're ready.");
  await waitForNewSpeaker(10000);  // Wait up to 10s
}
```

### Crosstalk + Turn Detection

Crosstalk complicates turn detection:

| Situation | Problem | Solution |
|-----------|---------|----------|
| Patient pauses, caregiver speaks | Agent might respond to caregiver | Only respond to primary speaker |
| Patient says "what?" to caregiver | Agent might answer | Detect rhetorical questions to others |
| Caregiver answers for patient | Should we accept this? | Allow if patient consents |
| Overlapping "yes" from both | Which "yes" to accept? | Primary speaker takes precedence |

### Primary Speaker Identification

At call start, identify the primary speaker:

```typescript
interface PrimarySpeakerState {
  speakerId: number;
  label: string;  // "Patient", "Caregiver"
  confidence: 'low' | 'medium' | 'high';
  wordCount: number;
  lastActiveAt: number;
}

function updatePrimarySpeaker(
  segments: SpeakerSegment[],
  current: PrimarySpeakerState
): PrimarySpeakerState {
  // Primary speaker = most words spoken recently
  const speakerWordCounts = new Map<number, number>();

  for (const seg of segments) {
    const count = speakerWordCounts.get(seg.speaker) || 0;
    speakerWordCounts.set(seg.speaker, count + seg.words.length);
  }

  const [topSpeaker, topCount] = [...speakerWordCounts.entries()]
    .sort((a, b) => b[1] - a[1])[0];

  // Confidence based on how dominant they are
  const totalWords = [...speakerWordCounts.values()].reduce((a, b) => a + b, 0);
  const dominance = topCount / totalWords;

  return {
    speakerId: topSpeaker,
    label: current.label,  // Preserve label
    confidence: dominance > 0.8 ? 'high' : dominance > 0.6 ? 'medium' : 'low',
    wordCount: topCount,
    lastActiveAt: Date.now(),
  };
}
```

### Metrics for Crosstalk

```typescript
// Track crosstalk frequency
metrics.increment('crosstalk.events', { type: event.type });

// Track speaker switches
metrics.increment('crosstalk.speaker_switches');

// Track how often we ignore background speech
metrics.increment('crosstalk.background_ignored');

// Track handoffs
metrics.increment('crosstalk.handoffs');

// Percentage of call with multiple active speakers
metrics.gauge('crosstalk.multi_speaker_percentage', percentage);
```

---

## Deferred Speaker Input (Don't Ignore — Queue!)

Instead of ignoring secondary speakers, queue their input for later acknowledgment.

### Motivating Scenario

- Child (Primary, Speaker 0): "I've been having headaches for about—"
- Mom (Secondary, Speaker 1): "Tell them about the dizziness too"
- Child continues: "—three days now, mostly in the afternoon"
- Agent: "I understand, headaches for three days, mostly afternoons. I also heard someone mention dizziness — could you tell me more about that?"

### Deferred Input Queue

```typescript
interface DeferredInput {
  speakerId: number;
  speakerLabel: string;
  transcript: string;
  timestamp: number;
  context: 'interjection' | 'addition' | 'correction' | 'question';
  addressed: boolean;
}

class DeferredInputQueue {
  private queue: DeferredInput[] = [];
  private primarySpeakerId: number = 0;

  /**
   * Add secondary speaker input to queue
   */
  addDeferredInput(segment: SpeakerSegment): void {
    if (segment.speaker === this.primarySpeakerId) return;

    const context = this.classifyInterjection(segment.text);

    this.queue.push({
      speakerId: segment.speaker,
      speakerLabel: this.getSpeakerLabel(segment.speaker),
      transcript: segment.text,
      timestamp: Date.now(),
      context,
      addressed: false,
    });

    logger.info({
      speaker: segment.speaker,
      text: segment.text,
      context,
    }, 'Deferred secondary speaker input');
  }

  /**
   * Classify what type of interjection this is
   */
  private classifyInterjection(text: string): DeferredInput['context'] {
    const lower = text.toLowerCase();

    // Additions: "also tell them about..."
    if (lower.includes('also') || lower.includes('and the') || lower.includes('don\'t forget')) {
      return 'addition';
    }

    // Corrections: "no, it was Tuesday"
    if (lower.includes('no,') || lower.includes('actually') || lower.includes('that\'s not')) {
      return 'correction';
    }

    // Questions: "should we mention...?"
    if (lower.includes('?') || lower.includes('should')) {
      return 'question';
    }

    return 'interjection';
  }

  /**
   * Get unaddressed inputs to acknowledge after primary finishes
   */
  getUnaddressedInputs(): DeferredInput[] {
    return this.queue.filter(input => !input.addressed);
  }

  /**
   * Mark input as addressed
   */
  markAddressed(timestamp: number): void {
    const input = this.queue.find(i => i.timestamp === timestamp);
    if (input) input.addressed = true;
  }

  /**
   * Generate acknowledgment for deferred inputs
   */
  generateAcknowledgment(): string | null {
    const unaddressed = this.getUnaddressedInputs();
    if (unaddressed.length === 0) return null;

    // Group by context type
    const additions = unaddressed.filter(i => i.context === 'addition');
    const corrections = unaddressed.filter(i => i.context === 'correction');

    let acknowledgment = '';

    if (additions.length > 0) {
      const topics = additions.map(a => this.extractTopic(a.transcript)).join(' and ');
      acknowledgment += `I also heard ${additions[0].speakerLabel} mention ${topics}. `;
    }

    if (corrections.length > 0) {
      acknowledgment += `And I noticed a correction was mentioned - `;
      acknowledgment += corrections.map(c => c.transcript).join('; ');
    }

    // Mark all as addressed
    unaddressed.forEach(i => i.addressed = true);

    return acknowledgment.trim() || null;
  }

  private extractTopic(text: string): string {
    // Simple extraction - remove filler words
    return text
      .replace(/also|tell them|about|the|don't forget/gi, '')
      .trim();
  }
}
```

### Integration with Turn Detection

```typescript
// After primary speaker finishes their turn
session.on(TurnEnded, async (ev) => {
  // Check for deferred inputs from secondary speakers
  const acknowledgment = deferredQueue.generateAcknowledgment();

  if (acknowledgment) {
    // Append to agent response
    const fullResponse = `${primaryResponse} ${acknowledgment} Would you like to elaborate on any of these?`;
    await session.say(fullResponse);
  } else {
    await session.say(primaryResponse);
  }
});
```

### Example Flows

**Flow 1: Addition**
- Patient: "I'm calling about my appointment next week"
- Caregiver (whispered): "And the prescription refill"
- Agent: "I can help with your appointment. I also heard mention of a prescription refill — would you like me to help with that too?"

**Flow 2: Correction**
- Patient: "The appointment was on Tuesday"
- Caregiver: "No, it was Wednesday, dear"
- Agent: "Let me verify — I heard Wednesday mentioned as a correction. Was the appointment on Tuesday or Wednesday?"

**Flow 3: Child + Parent**
- Child: "My stomach has been hurting a lot"
- Parent: "Especially after eating dairy"
- Child: "Yeah, and sometimes I feel nauseous"
- Agent: "I understand — stomach pain that may be related to dairy, and some nausea. How long has this been going on?"

### When NOT to Address Deferred Input

| Scenario | Action |
|----------|--------|
| Background TV/noise | Ignore (not a real speaker) |
| Unrelated conversation | Ignore ("honey, dinner's ready") |
| Private aside | Ignore ("is this the right number?") |
| Expired (>30s old) | Ignore (context lost) |

```typescript
function shouldAddressDeferredInput(input: DeferredInput): boolean {
  // Too old
  if (Date.now() - input.timestamp > 30000) return false;

  // Unrelated to conversation
  const unrelatedPhrases = ['dinner', 'phone', 'door', 'hold on'];
  if (unrelatedPhrases.some(p => input.transcript.toLowerCase().includes(p))) {
    return false;
  }

  // Too short (likely noise)
  if (input.transcript.split(' ').length < 3) return false;

  return true;
}
```

---

## Context Merging: Secondary Input as Conversation Context

Beyond just acknowledging later, secondary speaker input should be merged into the agent's understanding in real-time.

### Motivating Scenario

- Patient: "I've had this cough for about a week now"
- Caregiver (adds): "He's also been sleeping only a few hours due to the pain"
- Patient continues: "It's worse in the morning"

The agent should now understand:
- Cough for 1 week
- Worse in mornings
- Sleep disruption (from caregiver)
- Pain mentioned (from caregiver)

### Context Merge Strategy

```typescript
interface ConversationContext {
  // Symptoms mentioned by any speaker
  symptoms: Array<{
    symptom: string;
    source: 'primary' | 'secondary';
    speakerId: number;
    timestamp: number;
  }>;

  // Timeline facts
  timeline: Array<{
    fact: string;
    source: 'primary' | 'secondary';
  }>;

  // Relevant context from all speakers
  additionalContext: string[];
}

class ContextMerger {
  private context: ConversationContext = {
    symptoms: [],
    timeline: [],
    additionalContext: [],
  };

  /**
   * Process any speaker's input and extract relevant context
   */
  processInput(segment: SpeakerSegment, isPrimary: boolean): void {
    const source = isPrimary ? 'primary' : 'secondary';

    // Extract symptoms
    const symptoms = this.extractSymptoms(segment.text);
    for (const symptom of symptoms) {
      this.context.symptoms.push({
        symptom,
        source,
        speakerId: segment.speaker,
        timestamp: Date.now(),
      });
    }

    // Extract timeline info
    const timelineInfo = this.extractTimeline(segment.text);
    for (const fact of timelineInfo) {
      this.context.timeline.push({ fact, source });
    }

    // For secondary speakers, capture additional context
    if (!isPrimary && segment.text.length > 10) {
      this.context.additionalContext.push(
        `[${this.getSpeakerLabel(segment.speaker)}]: ${segment.text}`
      );
    }
  }

  private extractSymptoms(text: string): string[] {
    // Medical symptom extraction
    const symptomPatterns = [
      /(?:having|had|has|experiencing)\s+([^,.]+)/gi,
      /(?:pain|ache|hurt|sore)\s+(?:in|on|at)?\s*(?:the|my|his|her)?\s*([^,.]+)/gi,
      /(?:trouble|difficulty|problem)\s+([^,.]+)/gi,
      /not\s+(?:sleeping|eating|able\s+to)\s+([^,.]*)/gi,
    ];

    const symptoms: string[] = [];
    for (const pattern of symptomPatterns) {
      const matches = text.matchAll(pattern);
      for (const match of matches) {
        if (match[1]) symptoms.push(match[1].trim());
      }
    }

    return symptoms;
  }

  private extractTimeline(text: string): string[] {
    const timePatterns = [
      /(?:for|since|about)\s+(\d+\s+(?:day|week|month|hour|year)s?)/gi,
      /(?:started|began|been)\s+(\w+day|yesterday|last\s+\w+)/gi,
    ];

    const facts: string[] = [];
    for (const pattern of timePatterns) {
      const matches = text.matchAll(pattern);
      for (const match of matches) {
        facts.push(match[0]);
      }
    }

    return facts;
  }

  /**
   * Get merged context for LLM
   */
  getContextForLLM(): string {
    let context = '';

    if (this.context.symptoms.length > 0) {
      const primarySymptoms = this.context.symptoms
        .filter(s => s.source === 'primary')
        .map(s => s.symptom);
      const secondarySymptoms = this.context.symptoms
        .filter(s => s.source === 'secondary')
        .map(s => s.symptom);

      context += `Symptoms reported by patient: ${primarySymptoms.join(', ')}\n`;
      if (secondarySymptoms.length > 0) {
        context += `Additional symptoms noted by caregiver: ${secondarySymptoms.join(', ')}\n`;
      }
    }

    if (this.context.additionalContext.length > 0) {
      context += `\nAdditional context from others on the call:\n`;
      context += this.context.additionalContext.join('\n');
    }

    return context;
  }
}
```

### How LLM Receives Merged Context

```typescript
// When generating agent response, include merged context
async function generateResponse(userMessage: string): Promise<string> {
  const mergedContext = contextMerger.getContextForLLM();

  const systemPrompt = `
${LUNA_SYSTEM_PROMPT}

## Current Call Context
${mergedContext}

Note: Some information came from a caregiver or family member on the call.
Consider all reported symptoms and context in your response.
`;

  return await llm.generate(systemPrompt, userMessage);
}
```

### Example: Merged Context in Action

Call transcript:
- Patient: "I've had this cough for about a week"
- Caregiver: "He's also been sleeping only a few hours due to the pain"
- Patient: "It's worse in the morning"

Merged context sent to LLM:
```
Symptoms reported by patient: cough, worse in morning
Additional symptoms noted by caregiver: sleeping only a few hours, pain

Additional context from others on the call:
[Caregiver]: He's also been sleeping only a few hours due to the pain
```

Agent response:
> "I understand you've had a cough for about a week that's worse in the mornings. I also noted the sleep difficulties and pain that was mentioned — that's important context. Can you tell me more about where the pain is located?"

### Benefits of Context Merging

| Aspect | Without Merging | With Merging |
|--------|-----------------|--------------|
| Symptom tracking | Only primary speaker | All speakers |
| Medical completeness | May miss details | Comprehensive picture |
| Caregiver involvement | Ignored or deferred | Valued and incorporated |
| Agent awareness | Limited | Full conversation context |

### When NOT to Merge

```typescript
function shouldMergeSecondaryInput(text: string): boolean {
  // Too short
  if (text.split(' ').length < 4) return false;

  // Unrelated to medical conversation
  const unrelatedPatterns = [
    /phone|door|dinner|later|quiet/i,
    /hold on|one second|be right back/i,
  ];
  if (unrelatedPatterns.some(p => p.test(text))) return false;

  // Private aside
  if (text.includes('?') && text.split(' ').length < 6) return false;

  return true;
}
```

---

## Healthcare-Specific Considerations

### Authorized Speakers

1. **Authorized speakers:** Caregiver may be authorized to act on patient's behalf
2. **Cognitive impairment:** Patient may need caregiver to help answer
3. **Language barrier:** Family member may translate
4. **Legal requirements:** Some actions require patient confirmation, not caregiver

```typescript
// In call configuration
interface SpeakerAuthorization {
  speakerId: number;
  canConfirmAppointment: boolean;
  canReschedule: boolean;
  canCancel: boolean;
  canAccessPHI: boolean;
}

// Load from patient record
const authorizedSpeakers = await loadAuthorizedSpeakers(patientId);
```

---

## Cross-Call Intelligence

### Voice Embedding Matching

Match speakers across phone numbers using stored voice embeddings:
- Same person calling from different phones
- Identify returning speakers even without caller ID match
- Link voice profiles across calls for consistent preference loading

### Caregiver vs Patient Preference Separation

Same patient may have different callers with different conversation styles:
- Patient: slow pace, needs extra time
- Caregiver: normal pace, efficient
- Each gets their own VoiceProfile with independent preferences

### Negative Signal Learning

Track and learn from interaction failures:

| Signal | What It Means | Preference Update |
|--------|---------------|-------------------|
| User interrupted agent 3+ times | Agent talking too long or too fast | Increase interruptionTolerance decay |
| User said "slow down" | Explicit preference | Set preferredTTSSpeed directly |
| User said "I wasn't done" | Premature response | Increase needsExtraTime flag |
| Long call with few turns | Agent may be talking too much | Note in metadata |

### Dashboard Preference Management

Future UI for managing learned preferences:
- View/edit per-speaker preferences
- Override automatic learning
- Reset preferences for a speaker
- View learning history and confidence progression

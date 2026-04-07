# Parallel Model Architecture for Voice Agent

## Decision Summary

**Architecture:** Hybrid Turn Routing with Background Context Processor
**Reasoning Model Goal:** Validation + Context Enrichment + Tool Execution (all three)
**Conflict Resolution:** Non-interruptive - reasoning feedback improves next turn, never interrupts current

---

## Problem Statement

The current voice agent uses a **single LLM per turn** (either Groq for speed OR Claude for reasoning). This creates a tradeoff:
- **Groq/Qwen3**: ~100-150ms TTFT, no tool calling, 400 tokens/sec
- **Claude**: ~200-350ms TTFT, full tool calling, better reasoning

The new architecture runs **two models in parallel**:
1. **Realtime Model (Qwen3/Groq)** - Handles immediate dialog (low latency)
2. **Reasoning Model (Claude)** - Validates, extracts entities, handles tools, enriches context

**Key principle:** The reasoning model NEVER interrupts the fast model mid-response. Instead, it enriches the context used by the fast model on the NEXT turn.

---

## Current Architecture

```
User Audio → Deepgram STT → Single LLM (Groq OR Claude) → Cartesia TTS → Audio Out
                                    ↓
                            ~400-500ms E2E latency
```

**Key Files:**
- `workers/livekit-agent.ts` - Main orchestration
- `src/agent/orchestration/groq-adapter.ts` - Fast model
- `src/agent/orchestration/mastra-adapter.ts` - Claude model
- `src/agent/conversation-state.ts` - State machine
- `src/state/redis.client.ts` - Session state

---

## Chosen Architecture: Hybrid Turn Routing with Background Enrichment

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                              USER TRANSCRIPT (from STT)                                  │
└─────────────────────────────────────────┬────────────────────────────────────────────────┘
                                          │
                                          ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                              TURN CLASSIFIER                                             │
│  ┌────────────────────────────────────────────────────────────────────────────────────┐  │
│  │ • Simple acks, greetings, yes/no        → FAST PATH                               │  │
│  │ • Tool-required (reschedule, cancel)    → REASONING PATH                          │  │
│  │ • Medical content                       → REASONING PATH                          │  │
│  │ • Uncertain/ambiguous                   → FAST PATH + BACKGROUND VALIDATION       │  │
│  └────────────────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────┬────────────────────────────────────────────────┘
                                          │
            ┌─────────────────────────────┼─────────────────────────────┐
            │                             │                             │
            ▼                             ▼                             ▼
┌───────────────────────┐    ┌───────────────────────┐    ┌───────────────────────┐
│      FAST PATH        │    │    REASONING PATH     │    │   PARALLEL PATH       │
│     (Qwen3/Groq)      │    │      (Claude)         │    │   Fast + Background   │
│                       │    │                       │    │                       │
│  • ~100-150ms TTFT    │    │  • ~200-350ms TTFT    │    │  Fast: ~100-150ms     │
│  • 6-turn context     │    │  • 10-turn context    │    │  Background: async    │
│  • No tool calling    │    │  • Full tool calling  │    │  No interruption      │
│  • Simple dialog      │    │  • Complex reasoning  │    │  Enriches next turn   │
└───────────┬───────────┘    └───────────┬───────────┘    └───────────┬───────────┘
            │                             │                             │
            │                             │                             │
            └─────────────────────────────┼─────────────────────────────┘
                                          │
                                          ▼
                              ┌───────────────────────┐
                              │       TTS OUTPUT      │
                              │      (Cartesia)       │
                              └───────────┬───────────┘
                                          │
                                          ▼
                              ┌───────────────────────┐
                              │    AUDIO TO CALLER    │
                              └───────────────────────┘

                    ║
                    ║  AFTER TURN COMPLETES (Non-blocking)
                    ║
                    ▼

┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                        BACKGROUND CONTEXT PROCESSOR                                      │
│                         (Runs async, never blocks)                                       │
│                                                                                          │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐ │
│  │   VALIDATION     │  │ ENTITY EXTRACT   │  │ CONTEXT SUMMARY  │  │  PHI DETECTION   │ │
│  │                  │  │                  │  │                  │  │                  │ │
│  │ • Was fast       │  │ • Patient name   │  │ • 1-2 sentence   │  │ • Mask SSN       │ │
│  │   response OK?   │  │ • DOB            │  │   summary of     │  │ • Mask DOB       │ │
│  │ • Any errors?    │  │ • Appointment    │  │   conversation   │  │ • Audit logging  │ │
│  │ • Correction     │  │   date/time      │  │   so far         │  │                  │ │
│  │   suggestions    │  │ • Intent         │  │                  │  │                  │ │
│  └──────────────────┘  └──────────────────┘  └──────────────────┘  └──────────────────┘ │
│                                          │                                              │
│                                          ▼                                              │
│                          ┌───────────────────────────────┐                              │
│                          │   REDIS STATE ENRICHMENT      │                              │
│                          │                               │                              │
│                          │   Stored for NEXT turn:       │                              │
│                          │   • extracted_entities        │                              │
│                          │   • context_summary           │                              │
│                          │   • validation_feedback       │                              │
│                          │   • intent_confidence         │                              │
│                          │   • suggested_corrections     │                              │
│                          └───────────────────────────────┘                              │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

**Key Design Principles:**

1. **Never interrupt current turn** - Reasoning feedback is stored and used on NEXT turn
2. **Tool calls always go to Claude** - Only Claude has tool calling capability
3. **Background always runs** - Even on FAST path turns, background enriches context
4. **State enrichment is additive** - Fast model reads enriched context from Redis

**Expected Latency:**
- Simple turns (~70%): ~100-150ms
- Tool/complex turns (~20%): ~200-350ms
- Uncertain turns (~10%): ~100-150ms (with async validation)

**Cost Impact:** ~20-30% increase over current single-model approach

---

## Turn Classification Logic

```typescript
function classifyTurn(transcript: string, phase: ConversationPhase): Route {
  // FAST: Greetings, simple acks, info queries
  if (/^(yes|no|okay|sure|thanks|bye|hello|hi)$/i.test(transcript)) return 'FAST';

  // DEEP: Medical content, tool-required actions
  if (/symptom|diagnosis|medication|reschedule|cancel/.test(transcript)) return 'DEEP';

  // PARALLEL: Uncertain cases
  return 'PARALLEL';
}
```

---

## State Synchronization

Both models share state via Redis with version vectors:
- **DEEP model writes** always win over FAST
- **Background processor** updates are additive (enrichment)
- **Conflict resolution** via timestamps when same priority

---

## Implementation Phases

### Phase 1: Turn Classifier
- Create `/src/agent/orchestration/turn-classifier.ts`
- Pattern matching for route classification
- Confidence scoring

### Phase 2: Parallel Inference Engine
- Create `/src/agent/orchestration/parallel-engine.ts`
- `processFastOnly`, `processDeepOnly`, `processParallel` methods
- Circuit breakers for each model

### Phase 3: Background Context Processor
- Create `/src/agent/orchestration/background-processor.ts`
- Async queue with non-blocking processing
- Entity extraction, PHI detection, summarization

### Phase 4: State Coordinator
- Extend `/src/state/redis.client.ts`
- Version vectors for conflict resolution
- Background sync enrichment

### Phase 5: Integration
- Update `workers/livekit-agent.ts` to use orchestrator
- Wire up AgentSession with parallel engine

### Phase 6: Observability
- Langfuse traces for model selection decisions
- Latency tracking per route type
- A/B testing framework

---

## Detailed Implementation

### Component 1: Turn Classifier (`src/agent/orchestration/turn-classifier.ts`)

```typescript
export type RouteDecision = 'FAST' | 'REASONING' | 'PARALLEL';

export interface ClassificationResult {
  route: RouteDecision;
  confidence: number;
  reasons: string[];
  requiresTools: boolean;
}

export function classifyTurn(
  transcript: string,
  phase: ConversationPhase,
  enrichedContext?: EnrichedContext
): ClassificationResult {
  const lower = transcript.toLowerCase().trim();

  // REASONING PATH: Tool-required actions
  const toolPatterns = [
    /reschedule|cancel|change.*appointment|book/i,
    /confirm.*appointment/i,
  ];

  for (const pattern of toolPatterns) {
    if (pattern.test(lower)) {
      return {
        route: 'REASONING',
        confidence: 0.95,
        reasons: ['tool_required'],
        requiresTools: true,
      };
    }
  }

  // REASONING PATH: Medical content
  const medicalPatterns = [
    /symptom|diagnosis|medication|allergy|treatment|prescription/i,
    /chest pain|breathing|bleeding|emergency/i,
  ];

  for (const pattern of medicalPatterns) {
    if (pattern.test(lower)) {
      return {
        route: 'REASONING',
        confidence: 0.90,
        reasons: ['medical_content'],
        requiresTools: false,
      };
    }
  }

  // FAST PATH: Simple acknowledgments
  const simplePatterns = [
    /^(yes|no|yeah|nope|okay|ok|sure|thanks|bye|hello|hi|speaking)$/i,
    /^(that's me|this is (he|she|him|her))$/i,
    /^(got it|i see|alright|sounds good)$/i,
  ];

  for (const pattern of simplePatterns) {
    if (pattern.test(lower)) {
      return {
        route: 'FAST',
        confidence: 0.95,
        reasons: ['simple_ack'],
        requiresTools: false,
      };
    }
  }

  // FAST PATH: Phase-based (greeting/farewell)
  if (phase === 'greeting' || phase === 'farewell') {
    return {
      route: 'FAST',
      confidence: 0.85,
      reasons: ['phase_simple'],
      requiresTools: false,
    };
  }

  // PARALLEL PATH: Uncertain cases (background validates)
  return {
    route: 'PARALLEL',
    confidence: 0.5,
    reasons: ['uncertain'],
    requiresTools: false,
  };
}
```

### Component 2: Parallel Inference Engine (`src/agent/orchestration/parallel-engine.ts`)

```typescript
export interface ParallelEngineConfig {
  fastAdapter: GroqLLMAdapter;
  reasoningAdapter: MastraLLMAdapter;
  backgroundProcessor: BackgroundContextProcessor;
}

export class ParallelInferenceEngine {
  async process(
    transcript: string,
    classification: ClassificationResult,
    stateMachine: ConversationStateMachine
  ): Promise<LLMStreamResponse> {

    // Enrich context from previous background processing
    const enrichedContext = await this.getEnrichedContext(stateMachine.getCallId());

    switch (classification.route) {
      case 'FAST':
        return this.processFast(transcript, stateMachine, enrichedContext);

      case 'REASONING':
        return this.processReasoning(transcript, stateMachine);

      case 'PARALLEL':
        return this.processParallel(transcript, stateMachine, enrichedContext);
    }
  }

  private async processFast(
    transcript: string,
    stateMachine: ConversationStateMachine,
    enrichedContext?: EnrichedContext
  ): Promise<LLMStreamResponse> {
    // Inject enriched context into system prompt
    const enhancedStateMachine = this.injectEnrichedContext(stateMachine, enrichedContext);

    const response = await this.config.fastAdapter.generateResponse(
      transcript,
      enhancedStateMachine
    );

    // Queue background processing (non-blocking)
    this.queueBackgroundProcessing(transcript, stateMachine);

    return response;
  }

  private async processReasoning(
    transcript: string,
    stateMachine: ConversationStateMachine
  ): Promise<LLMStreamResponse> {
    // Full Claude with tool calling
    return this.config.reasoningAdapter.generateResponse(transcript, stateMachine);
  }

  private async processParallel(
    transcript: string,
    stateMachine: ConversationStateMachine,
    enrichedContext?: EnrichedContext
  ): Promise<LLMStreamResponse> {
    // Start fast response immediately
    const fastResponse = await this.processFast(transcript, stateMachine, enrichedContext);

    // Start reasoning in background for validation
    this.queueValidation(transcript, stateMachine, fastResponse.fullResponse);

    // Return fast response (no interruption)
    return fastResponse;
  }

  private queueBackgroundProcessing(
    transcript: string,
    stateMachine: ConversationStateMachine
  ): void {
    // Fire and forget - background processor handles async
    this.config.backgroundProcessor.process({
      callId: stateMachine.getCallId(),
      transcript,
      conversationHistory: stateMachine.getConversationHistory(),
      currentPhase: stateMachine.getPhase(),
    }).catch(err => logger.warn({ err }, 'Background processing failed'));
  }
}
```

### Component 3: Background Context Processor (`src/agent/orchestration/background-processor.ts`)

```typescript
export interface BackgroundResult {
  entities: ExtractedEntities;
  contextSummary: string;
  validationFeedback?: ValidationFeedback;
  suggestedCorrections?: string;
  intentConfidence: number;
  phiDetected: PHIDetection[];
}

export class BackgroundContextProcessor {
  private queue = new AsyncQueue<BackgroundTask>();

  async process(task: BackgroundTask): Promise<void> {
    this.queue.enqueue(task);
    // Returns immediately - processing happens async
  }

  private async processTask(task: BackgroundTask): Promise<void> {
    const result = await this.analyzeConversation(task);
    await this.storeEnrichment(task.callId, result);
  }

  private async analyzeConversation(task: BackgroundTask): Promise<BackgroundResult> {
    const response = await anthropic.messages.create({
      model: 'claude-3-5-haiku-20241022',
      max_tokens: 500,
      messages: [{
        role: 'user',
        content: this.buildAnalysisPrompt(task),
      }],
    });

    return this.parseAnalysisResponse(response);
  }

  private buildAnalysisPrompt(task: BackgroundTask): string {
    const transcript = task.conversationHistory
      .slice(-10) // Last 10 turns for context
      .map(t => `${t.role.toUpperCase()}: ${t.content}`)
      .join('\n');

    return `Analyze this healthcare scheduling conversation. Return JSON:

{
  "entities": {
    "patientName": "string or null",
    "dateOfBirth": "string or null",
    "appointmentDate": "string or null",
    "appointmentTime": "string or null",
    "intent": "confirm|reschedule|cancel|inquiry|null"
  },
  "contextSummary": "1-2 sentence summary for next turn",
  "intentConfidence": 0.0-1.0,
  "validationFeedback": {
    "lastResponseOk": true/false,
    "issues": ["list of issues if any"],
    "suggestedCorrection": "string if needed"
  },
  "phiDetected": [{"type": "name|dob|ssn", "masked": "***"}]
}

Conversation (phase: ${task.currentPhase}):
${transcript}`;
  }

  private async storeEnrichment(callId: string, result: BackgroundResult): Promise<void> {
    const redis = getRedisClient();
    const key = `enrichment:${callId}`;

    await redis.set(key, JSON.stringify({
      ...result,
      processedAt: Date.now(),
    }), 'EX', 3600); // 1 hour TTL
  }
}
```

### Component 4: State Enrichment Integration

**In `workers/livekit-agent.ts`:**

```typescript
// Before generating LLM response, inject enriched context
session.on(voice.AgentSessionEventTypes.UserInputTranscribed, async (ev) => {
  if (!ev.isFinal) return;

  // Get enriched context from background processor
  const enrichedContext = await getEnrichedContext(callId);

  // Classify the turn
  const classification = classifyTurn(
    ev.transcript,
    stateMachine.getPhase(),
    enrichedContext
  );

  // Inject enrichment into system prompt if available
  if (enrichedContext) {
    const contextPrompt = buildEnrichedContextPrompt(enrichedContext);
    // Prepend to conversation context
    stateMachine.setMetadata('enrichedContext', contextPrompt);
  }

  // Route to appropriate model
  const response = await parallelEngine.process(
    ev.transcript,
    classification,
    stateMachine
  );
});

function buildEnrichedContextPrompt(ctx: EnrichedContext): string {
  const parts = [];

  if (ctx.contextSummary) {
    parts.push(`Conversation so far: ${ctx.contextSummary}`);
  }

  if (ctx.entities.patientName) {
    parts.push(`Patient name detected: ${ctx.entities.patientName}`);
  }

  if (ctx.validationFeedback?.issues?.length > 0) {
    parts.push(`Note: Previous response had issues: ${ctx.validationFeedback.issues.join(', ')}`);
    if (ctx.validationFeedback.suggestedCorrection) {
      parts.push(`Consider clarifying: ${ctx.validationFeedback.suggestedCorrection}`);
    }
  }

  return parts.join('\n');
}
```

---

## Files to Create/Modify

| Action | File | Description |
|--------|------|-------------|
| CREATE | `src/agent/orchestration/turn-classifier.ts` | Turn classification logic |
| CREATE | `src/agent/orchestration/parallel-engine.ts` | Parallel inference orchestrator |
| CREATE | `src/agent/orchestration/background-processor.ts` | Async context processor |
| CREATE | `src/agent/orchestration/enriched-context.ts` | Context enrichment types/helpers |
| MODIFY | `workers/livekit-agent.ts` | Integrate parallel engine |
| MODIFY | `src/state/redis.client.ts` | Add enrichment storage functions |
| MODIFY | `src/agent/orchestration/llm-adapter.factory.ts` | Support parallel engine creation |

---

## Verification Plan

1. **Unit tests** for turn classifier
   - Test each classification pattern
   - Test phase-based routing
   - Test confidence scoring

2. **Integration tests**
   - Mock LLM responses for fast/reasoning paths
   - Verify background processor queue
   - Verify state enrichment flow

3. **Manual testing**
   - Test conversation with simple acks (should use fast path)
   - Test appointment rescheduling (should use reasoning path)
   - Test uncertain content (should use parallel path)

4. **Langfuse observability**
   - Track route decisions per turn
   - Track latency per route type
   - Track background processing timing

5. **Production A/B test**
   - Compare call quality metrics
   - Compare latency metrics
   - Compare cost per call

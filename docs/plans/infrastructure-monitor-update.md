# Infrastructure Monitor Update Plan

## Overview

Update the voice-infra-ui to reflect the current architecture with new components: Batch Processor, Call Queue, Retry Engine, Alerting, and LLM Router.

## Current State

The infrastructure monitor shows basic components but is missing:
- Batch Processor worker (outbound calls)
- Call Queue system (Redis + MongoDB dual storage)
- Retry Engine with escalation
- Alerting system (Slack/Discord)
- LLM Router (Qwen ↔ Claude)
- Rate limiting per provider
- Queue statistics
- Langfuse observability (separate EC2 instance)

## Changes

### 1. Add New Infrastructure Nodes

**File**: `voice-infra-ui/src/hooks/useInfrastructure.ts`

Add nodes for:
| Node ID | Name | Type | Environment |
|---------|------|------|-------------|
| batch-processor | Batch Processor | worker | local |
| call-queue | Call Queue | queue | local |
| retry-engine | Retry Engine | service | local |
| alerting | Alerting | service | external |
| llm-router | LLM Router | router | local |
| anthropic | Claude LLM | llm | external |
| langfuse | Langfuse | observability | aws |

**Langfuse EC2 Instance:**
- Instance ID: `i-0bd475cf2998c41ab`
- Name: `langfuse-dev`
- Public IP: `100.48.189.218`
- Type: `t3.medium`
- Health endpoint: `http://100.48.189.218:3000/api/public/health`

Update edges to show new connections:
- batch-processor → call-queue (Dequeue)
- batch-processor → livekit (SIP Call)
- call-queue → redis (State)
- call-queue → mongodb (Persist)
- retry-engine → call-queue (Retry)
- agent-worker → llm-router (Route)
- llm-router → groq (Fast)
- llm-router → anthropic (Complex)
- supervisor → alerting (Alerts)
- agent-worker → langfuse (Traces)

### 2. Update Node Types

**File**: `voice-infra-ui/src/types/index.ts`

Add new node types:
```typescript
type NodeType =
  | 'pstn' | 'sip' | 'livekit' | 'redis' | 'mongodb'
  | 'graphql' | 'worker' | 'supervisor' | 's3'
  | 'stt' | 'tts' | 'llm'
  | 'queue' | 'service' | 'router' | 'observability';  // NEW
```

### 3. Add Node Icons

**File**: `voice-infra-ui/src/components/nodes/InfrastructureNode.tsx`

Add icons:
- queue → `ListOrdered` (from lucide-react)
- service → `Cog`
- router → `GitBranch`
- observability → `Activity` or `BarChart3`

### 4. Update Health Service

**File**: `src/health/health.service.ts`

Add checks for:
- Queue stats (via Redis `getQueueStats()`)
- Anthropic API availability
- Batch processor status (via supervisor heartbeat)
- Langfuse health (HTTP check to EC2 instance)

Add to response:
```typescript
components: {
  // existing...
  queue: { status, pending, retry, inProgress },
  anthropic: { status, latency, provider: 'anthropic' },
  langfuse: { status, latency, url: 'http://100.48.189.218:3000' },
}
```

**Langfuse Health Check:**
```typescript
async function checkLangfuse(): Promise<ComponentHealth> {
  const start = Date.now();
  try {
    const response = await fetch('http://100.48.189.218:3000/api/public/health', {
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      return { status: 'ok', latency: Date.now() - start };
    }
    return { status: 'degraded', message: `HTTP ${response.status}` };
  } catch (error) {
    return { status: 'error', message: 'Langfuse unreachable' };
  }
}
```

### 5. Update Health Server

**File**: `src/health/health.server.ts`

Add `/health/queue` endpoint for detailed queue stats:
```json
{
  "pending": 12,
  "retry": 3,
  "inProgress": 2,
  "completedToday": 45,
  "dailyLimit": 500,
  "retryLimit": 500
}
```

### 6. Update Topology Layout

**File**: `voice-infra-ui/src/components/InfrastructureGraph.tsx`

Reorganize positions for new nodes:
```
Row 1: Twilio, Deepgram, Cartesia, Groq, Claude (external)
Row 2: LiveKit-SIP, LiveKit, Agent-Worker, LLM-Router, Langfuse
Row 3: MongoDB, Redis, Call-Queue, Batch-Processor
Row 4: GraphQL, MinIO, Retry-Engine, Alerting, Supervisor
```

### 7. Add Queue Stats Panel

**File**: `voice-infra-ui/src/components/layout/Sidebar.tsx`

Add queue statistics below the existing stats:
- Pending calls
- Retry queue
- In progress
- Daily progress (45/500)

### 8. Add Langfuse Configuration

**File**: `src/config/config.ts`

Add Langfuse URL to config (already has LANGFUSE_HOST, use that):
```typescript
langfuse: {
  host: env.LANGFUSE_HOST || 'http://100.48.189.218:3000',
  // existing keys...
}
```

## Files to Modify

1. `voice-infra-ui/src/hooks/useInfrastructure.ts` - Add nodes/edges
2. `voice-infra-ui/src/types/index.ts` - Add node types
3. `voice-infra-ui/src/components/nodes/InfrastructureNode.tsx` - Add icons
4. `voice-infra-ui/src/components/InfrastructureGraph.tsx` - Update layout
5. `src/health/health.service.ts` - Add queue/anthropic/langfuse checks
6. `src/health/health.server.ts` - Add queue endpoint
7. `src/config/config.ts` - Ensure Langfuse host is configurable

## Verification

1. Start the agent supervisor: `pnpm dev`
2. Start the infrastructure UI: `cd voice-infra-ui && pnpm dev`
3. Open http://localhost:3002 (or assigned port)
4. Verify:
   - All new nodes appear in topology (including Langfuse)
   - Connections show correct status
   - Queue stats display in sidebar
   - Health endpoint returns queue data: `curl http://localhost:9090/health/ready`
   - Queue endpoint works: `curl http://localhost:9090/health/queue`
   - Langfuse node shows online when EC2 is running
   - Langfuse health check: `curl http://100.48.189.218:3000/api/public/health`

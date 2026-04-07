# Outbound Call System

## Overview

The outbound call system enables automated patient outreach campaigns for appointment reminders, confirmations, and follow-ups. It handles **100-250 calls per day** in configurable batches with intelligent retry logic.

```mermaid
flowchart TB
    subgraph input["Input"]
        API["API<br/>Enqueue Calls"]
        Dashboard["Dashboard<br/>Campaign Manager"]
    end

    subgraph queue["Queue System"]
        Redis["Redis<br/>ZSET Queues"]
        MongoDB["MongoDB<br/>CallQueueItem"]
    end

    subgraph processor["Batch Processor"]
        Worker["Batch Worker<br/>batch-processor.ts"]
        RateLimiter["Rate Limiter"]
        RetryEngine["Retry Engine"]
    end

    subgraph calling["Call Execution"]
        LiveKit["LiveKit<br/>Room + SIP"]
        Agent["Voice Agent<br/>Luna"]
    end

    subgraph outcomes["Outcomes"]
        Complete["Completed<br/>confirmed, rescheduled"]
        Retry["Retry<br/>no_answer, busy"]
        Escalate["Escalate<br/>wrong_number, exhausted"]
    end

    API --> Redis
    Dashboard --> Redis
    Redis --> Worker
    MongoDB --> Worker
    Worker --> RateLimiter
    RateLimiter --> LiveKit
    LiveKit --> Agent
    Agent --> Complete
    Agent --> Retry
    Agent --> Escalate
    Retry --> RetryEngine
    RetryEngine --> Redis
    Escalate --> MongoDB
```

---

## Quick Start

### 1. Configure Environment

Add to `.env`:
```bash
# Outbound SIP
SIP_OUTBOUND_TRUNK_ID=your-trunk-id
SIP_OUTBOUND_NUMBER=+15551234567

# Batch Processing
BATCH_SIZE=25
MAX_CONCURRENT_CALLS=5
BATCH_INTERVAL_MS=60000

# Call Windows
CALL_WINDOW_START=09:00
CALL_WINDOW_END=20:00
CALL_TIMEZONE=America/New_York

# Retry Limits
MAX_DAILY_ATTEMPTS_PER_PATIENT=3
MAX_TOTAL_DAILY_CALLS=500
```

### 2. Start the Batch Processor

```bash
# Development
pnpm batch:start:dev

# Production
pnpm batch:start
```

### 3. Enqueue Calls

```typescript
import { getCallQueueService } from './src/queue/call-queue.service.js';

const queueService = getCallQueueService();

// Single call
await queueService.enqueueCall({
  patientId: 'pat_123',
  patientPhone: '+15551234567',
  patientName: 'John Smith',
  appointmentId: 'apt_456',
  appointmentDate: 'January 15',
  appointmentTime: '2:30 PM',
  providerName: 'Dr. Johnson',
  priority: 7, // 1-10, higher = more urgent
});

// Batch enqueue
const result = await queueService.enqueueBatch([
  { patientId: 'pat_1', patientPhone: '+15551111111', patientName: 'Patient 1', ... },
  { patientId: 'pat_2', patientPhone: '+15552222222', patientName: 'Patient 2', ... },
]);
console.log(`Enqueued: ${result.success.length}, Failed: ${result.failed.length}`);
```

---

## Architecture

### Data Models

#### CallQueueItem

Tracks individual calls through the queue lifecycle.

```typescript
interface ICallQueueItem {
  queueItemId: string;        // Unique identifier
  campaignId?: string;        // Optional campaign grouping

  // Patient info
  patientId: string;
  patientPhone: string;
  patientName: string;
  appointmentId?: string;

  // Queue status
  status: 'pending' | 'scheduled' | 'in_progress' | 'completed' | 'failed' | 'retry_pending' | 'exhausted';
  priority: number;           // 1-10

  // Scheduling
  scheduledAt?: Date;
  notBefore?: Date;           // Earliest call time
  notAfter?: Date;            // Latest call time (deadline)

  // Retry tracking
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt?: Date;
  nextRetryAt?: Date;

  // Results
  disposition?: CallDisposition;
  callId?: string;
  attemptHistory: AttemptRecord[];
}
```

#### RetryPolicy

Configurable retry rules per disposition.

```typescript
interface IRetryPolicy {
  policyId: string;
  name: string;
  isDefault: boolean;

  rules: {
    disposition: CallDisposition;
    maxRetries: number;
    retryDelayMinutes: number[];  // Progressive delays
    skipRetry?: boolean;
  }[];

  // Call window
  callWindowStart: string;    // "09:00"
  callWindowEnd: string;      // "20:00"
  timezone: string;

  maxDailyAttemptsPerPatient: number;
  allowWeekends: boolean;
  blockedDates: string[];
}
```

#### HumanEscalation

Records calls that need manual follow-up.

```typescript
interface IHumanEscalation {
  escalationId: string;
  queueItemId: string;
  patientId: string;
  patientPhone: string;
  patientName: string;

  reason: 'retries_exhausted' | 'wrong_number' | 'special_request' | 'technical_issue' | 'complaint';
  priority: number;

  attemptHistory: AttemptRecord[];
  status: 'pending' | 'assigned' | 'in_progress' | 'completed' | 'skipped';
  assignedTo?: string;
  resolutionNotes?: string;
}
```

---

## Call Dispositions

| Disposition | Description | Retry? | Max Retries | Delays |
|-------------|-------------|--------|-------------|--------|
| `confirmed` | Appointment confirmed | No | 0 | - |
| `rescheduled` | Appointment rescheduled | No | 0 | - |
| `cancelled` | Appointment cancelled | No | 0 | - |
| `no_answer` | No one answered | Yes | 3 | 30min, 2hr, next day |
| `busy` | Line busy | Yes | 5 | 5min, 15min, 30min, 1hr, 2hr |
| `voicemail` | Reached voicemail | Yes | 2 | 4hr, next day |
| `disconnected` | Call dropped | Yes | 2 | 5min, 30min |
| `patient_hangup` | Patient hung up early | Yes | 1 | 2hr |
| `wrong_number` | Not the right person | No | 0 | Escalate |
| `agent_error` | Technical failure | Yes | 3 | 1min, 5min, 15min |
| `provider_error` | Service failure | Yes | 2 | 5min, 30min |

---

## Queue Flow

```mermaid
stateDiagram-v2
    [*] --> Pending: Enqueue
    Pending --> InProgress: Batch picks up
    InProgress --> Completed: Success disposition
    InProgress --> RetryPending: Retryable disposition
    InProgress --> Exhausted: Max retries reached
    RetryPending --> Pending: Retry time reached
    Exhausted --> Escalated: Create escalation
    Completed --> [*]
    Escalated --> [*]
```

### Queue States

| State | Description |
|-------|-------------|
| `pending` | Waiting in queue, ready for processing |
| `scheduled` | Scheduled for a specific future time |
| `in_progress` | Currently being called |
| `completed` | Call finished with terminal disposition |
| `retry_pending` | Waiting for scheduled retry time |
| `failed` | Call failed, may or may not retry |
| `exhausted` | All retry attempts used, needs escalation |

---

## Batch Processor

The batch processor runs as a separate worker process that:

1. **Pulls calls from queue** - Gets next batch of ready calls
2. **Checks rate limits** - Ensures provider APIs aren't overwhelmed
3. **Creates LiveKit rooms** - Sets up audio infrastructure
4. **Initiates SIP calls** - Dials patients via outbound trunk
5. **Monitors call progress** - Tracks call status
6. **Handles completion** - Updates disposition and schedules retries

### Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `BATCH_SIZE` | 25 | Calls to process per batch |
| `MAX_CONCURRENT_CALLS` | 5 | Maximum simultaneous calls |
| `BATCH_INTERVAL_MS` | 60000 | Time between batch runs (1 min) |

### Call Window

Calls are only placed within the configured window:

| Setting | Default | Description |
|---------|---------|-------------|
| `CALL_WINDOW_START` | 09:00 | Earliest call time (24h) |
| `CALL_WINDOW_END` | 20:00 | Latest call time (24h) |
| `CALL_TIMEZONE` | America/New_York | Timezone for window |

Retries scheduled outside the window are automatically moved to the next valid time.

---

## Rate Limiting

The rate limiter protects external provider APIs from being overwhelmed.

### Default Limits

| Provider | Requests/min | Concurrent |
|----------|-------------|------------|
| Deepgram | 100 | 10 |
| Cartesia | 60 | 5 |
| Groq | 100 | 5 |
| Anthropic | 50 | 5 |
| LiveKit | 200 | 25 |
| Twilio | 100 | 10 |

### Usage

```typescript
import { getRateLimiter } from './src/resilience/rate-limiter.js';

const limiter = getRateLimiter();

// Check if allowed
const result = await limiter.checkLimit('deepgram');
if (!result.allowed) {
  console.log(`Rate limited, retry in ${result.retryAfterMs}ms`);
}

// Execute with automatic rate limiting
const transcript = await limiter.withRateLimit('deepgram', async () => {
  return deepgram.transcribe(audio);
});
```

---

## Retry Engine

The retry engine determines when and whether to retry failed calls.

### How It Works

1. **Check disposition rules** - Find retry config for this outcome
2. **Verify attempt limits** - Patient daily limit, total retries, max attempts
3. **Calculate delay** - Progressive backoff based on attempt number
4. **Adjust for call window** - Move to next valid calling time
5. **Schedule or escalate** - Either queue retry or create escalation

### Progressive Delays

Delays increase with each attempt to avoid harassment:

```
Attempt 1: 30 minutes
Attempt 2: 2 hours
Attempt 3: Next day (24 hours)
```

### Example Flow

```mermaid
sequenceDiagram
    participant BP as Batch Processor
    participant RE as Retry Engine
    participant QS as Queue Service
    participant ES as Escalation

    BP->>QS: completeCall(item, 'no_answer')
    QS->>RE: shouldRetry(item, 'no_answer')
    RE->>RE: Check rules: maxRetries=3
    RE->>RE: Check attempts: 1/3
    RE->>RE: Calculate delay: 30min
    RE->>RE: Adjust for window: 9:00 AM tomorrow
    RE-->>QS: { shouldRetry: true, nextRetryAt: ... }
    QS->>QS: scheduleRetry(item, nextRetryAt)

    Note over BP,ES: After 3 failed attempts...

    BP->>QS: completeCall(item, 'no_answer')
    QS->>RE: shouldRetry(item, 'no_answer')
    RE->>RE: Check attempts: 3/3
    RE-->>QS: { shouldRetry: false, escalate: true }
    QS->>ES: createEscalation(item, 'retries_exhausted')
```

---

## Human Escalation

When calls cannot be completed automatically, they're escalated for manual follow-up.

### Escalation Reasons

| Reason | Priority | Description |
|--------|----------|-------------|
| `complaint` | 10 | Patient expressed complaint |
| `wrong_number` | 8 | Phone number is incorrect |
| `special_request` | 7 | Patient requested human callback |
| `technical_issue` | 6 | Persistent technical problems |
| `retries_exhausted` | 5 | All retry attempts failed |

### Managing Escalations

```typescript
import { getRetryEngine } from './src/retry/retry-engine.js';

const engine = getRetryEngine();

// Get pending escalations
const escalations = await engine.getPendingEscalations({ limit: 50 });

// Assign to staff member
await engine.assignEscalation('esc_123', 'user_456');

// Complete with resolution
await engine.completeEscalation('esc_123', 'Called patient directly, confirmed appointment');
```

---

## Redis Data Structures

### Pending Queue
```
Key: queue:calls:pending
Type: ZSET
Score: (10 - priority) * 1e13 + scheduledAt.getTime()
Value: queueItemId
```

### Retry Queue
```
Key: queue:calls:retry
Type: ZSET
Score: nextRetryAt.getTime()
Value: queueItemId
```

### In-Progress Tracking
```
Key: queue:calls:in_progress:{queueItemId}
Type: STRING
Value: timestamp
TTL: 3600 (1 hour auto-cleanup)
```

### Rate Limiting
```
Key: ratelimit:{provider}:{minute}
Type: STRING (counter)
TTL: 120 seconds
```

### Daily Attempts
```
Key: daily_attempts:{date}:{patientId}
Type: STRING (counter)
TTL: End of day + 1 hour
```

---

## Monitoring

### Queue Statistics

```typescript
const stats = await queueService.getQueueStats();
// {
//   pending: 45,
//   retry: 12,
//   inProgress: 5,
//   completed: 180,
//   failed: 8,
//   exhausted: 3,
//   todayTotal: 196,
//   todayRemaining: 304
// }
```

### Real-time Events

Subscribe to call status events via Redis pub/sub:

```typescript
import { subscribeToAllCallStatus } from './src/state/redis.client.js';

const unsubscribe = subscribeToAllCallStatus((event) => {
  console.log(`Call ${event.callId}: ${event.event}`);
  // Events: ringing, connected, speaking, ended, failed
});
```

### Prometheus Metrics (Planned)

- `call_queue_depth` - Pending calls gauge
- `calls_processed_total{disposition}` - Counter by outcome
- `call_attempts_histogram` - Attempts before success
- `retries_scheduled_total{disposition}` - Retry counter
- `rate_limit_hits_total{provider}` - Rate limit events

---

## Capacity Planning

### Target: 250 calls/day in batches of 25

| Metric | Value |
|--------|-------|
| Peak calling hours | 6 hours (9am-12pm, 1pm-4pm) |
| Calls per hour | ~42 |
| Avg call duration | 2-3 minutes |
| Concurrent calls needed | 5 (with buffer) |
| Batch workers | 1-2 |

### Scaling Considerations

| Daily Calls | Batch Workers | Concurrent | Notes |
|-------------|---------------|------------|-------|
| 100-250 | 1 | 5 | Current setup |
| 250-500 | 2 | 10 | Add second worker |
| 500-1000 | 3-4 | 15-20 | Multiple instances |
| 1000+ | Auto-scale | Variable | K8s/ECS scaling |

---

## API Integration

### Enqueue Endpoint (Planned)

```
POST /api/queue/enqueue
Content-Type: application/json

{
  "patientId": "pat_123",
  "patientPhone": "+15551234567",
  "patientName": "John Smith",
  "appointmentId": "apt_456",
  "priority": 7,
  "scheduledAt": "2024-01-15T14:30:00Z"
}
```

### Batch Enqueue Endpoint (Planned)

```
POST /api/queue/batch
Content-Type: application/json

{
  "campaignId": "camp_reminder_jan",
  "calls": [
    { "patientId": "pat_1", ... },
    { "patientId": "pat_2", ... }
  ]
}
```

### Queue Status Endpoint (Planned)

```
GET /api/queue/status

Response:
{
  "pending": 45,
  "retry": 12,
  "inProgress": 5,
  "todayTotal": 196,
  "todayRemaining": 304
}
```

### Control Endpoints (Planned)

```
POST /api/batch/pause    # Pause processing
POST /api/batch/resume   # Resume processing
GET  /api/batch/status   # Processor stats
```

---

## Troubleshooting

### Calls Not Being Processed

1. Check call window: `CALL_WINDOW_START` and `CALL_WINDOW_END`
2. Verify batch processor is running: `pnpm batch:start`
3. Check queue depth: `await queueService.getQueueStats()`
4. Verify SIP trunk configured: `SIP_OUTBOUND_TRUNK_ID`

### High Retry Rates

1. Review call dispositions in MongoDB
2. Check for technical issues (`agent_error`, `provider_error`)
3. Verify phone numbers are valid
4. Consider adjusting call times

### Rate Limiting Issues

1. Check rate limiter stats: `await limiter.getStats()`
2. Review provider quotas
3. Reduce `MAX_CONCURRENT_CALLS` if needed
4. Increase `BATCH_INTERVAL_MS` for slower processing

### Escalation Backlog

1. Query pending escalations
2. Assign to staff members
3. Review common escalation reasons
4. Update phone numbers for `wrong_number` cases

# API Reference

## Overview

The conversational-infra backend exposes a GraphQL API for dashboard operations and a REST API for webhooks.

```mermaid
flowchart TB
    subgraph clients["Clients"]
        Dashboard["Voice Dashboard<br/>:3003"]
        Twilio["Twilio"]
        LK["LiveKit"]
    end

    subgraph api["Backend API :9090"]
        GraphQL["/graphql<br/>Apollo Server"]
        Health["/voice/health/*"]
        Webhooks["/voice/webhooks/*"]
    end

    subgraph data["Data Layer"]
        Redis["Redis<br/>Active Calls"]
        MongoDB["MongoDB<br/>Call History"]
        LiveKit["LiveKit<br/>Token Generation"]
    end

    Dashboard -->|Queries/Mutations| GraphQL
    Twilio -->|POST| Webhooks
    LK -->|POST| Webhooks

    GraphQL --> Redis
    GraphQL --> MongoDB
    GraphQL --> LiveKit
    Webhooks --> Redis
```

---

## GraphQL API

### Endpoint

```
POST http://localhost:9090/graphql
```

GraphQL Playground available at `http://localhost:9090/graphql` in development mode.

---

## Queries

### activeCalls

Get all currently active calls from Redis.

```graphql
query {
  activeCalls {
    id
    callId
    callerPhone
    patientId
    patientName
    agentId
    agentName
    direction
    startTime
    duration
    state
    lastTranscript
    conversationHistory {
      role
      content
      timestamp
    }
  }
}
```

**Response:**
```json
{
  "data": {
    "activeCalls": [
      {
        "id": "room-_+12129698870_abc123",
        "callId": "room-_+12129698870_abc123",
        "callerPhone": "+12129698870",
        "patientName": "John Smith",
        "agentName": "Luna",
        "direction": "inbound",
        "startTime": "2026-01-26T15:30:00.000Z",
        "duration": 45,
        "state": "confirmation",
        "conversationHistory": [
          {
            "role": "assistant",
            "content": "Hello! I'm Luna calling about your appointment.",
            "timestamp": "2026-01-26T15:30:01.000Z"
          }
        ]
      }
    ]
  }
}
```

---

### dashboardStats

Get dashboard statistics for today.

```graphql
query {
  dashboardStats {
    activeCalls
    totalCallsToday
    avgDuration
    avgWaitTime
    successRate
    outcomeBreakdown {
      confirmed
      rescheduled
      cancelled
      noAnswer
      failed
    }
  }
}
```

**Response:**
```json
{
  "data": {
    "dashboardStats": {
      "activeCalls": 2,
      "totalCallsToday": 47,
      "avgDuration": 95,
      "avgWaitTime": 0,
      "successRate": 85.5,
      "outcomeBreakdown": {
        "confirmed": 32,
        "rescheduled": 8,
        "cancelled": 3,
        "noAnswer": 2,
        "failed": 2
      }
    }
  }
}
```

---

### callHistory

Get paginated call history from MongoDB.

```graphql
query CallHistory($page: Int, $pageSize: Int, $filters: CallHistoryFilters) {
  callHistory(page: $page, pageSize: $pageSize, filters: $filters) {
    calls {
      id
      callId
      callerPhone
      patientName
      agentName
      direction
      startTime
      endTime
      duration
      outcome
      sentiment
      hasRecording
    }
    total
    page
    pageSize
    totalPages
  }
}
```

**Variables:**
```json
{
  "page": 1,
  "pageSize": 20,
  "filters": {
    "startDate": "2026-01-01",
    "endDate": "2026-01-31",
    "outcome": "confirmed",
    "search": "Smith"
  }
}
```

---

### callDetail

Get full details of a specific call.

```graphql
query CallDetail($id: String!) {
  callDetail(id: $id) {
    id
    callId
    callerPhone
    patientName
    agentName
    direction
    startTime
    endTime
    duration
    outcome
    sentiment
    hasRecording
    audioUrl
    transcript {
      id
      timestamp
      speaker
      text
      confidence
    }
    metrics {
      totalTokens
      avgLLMLatency
      avgTTSLatency
      turnCount
    }
  }
}
```

---

## Mutations

### getListenToken

Get a LiveKit token for listen-in mode (observer).

```graphql
mutation GetListenToken($callId: ID!) {
  getListenToken(callId: $callId) {
    token
    roomName
    serverUrl
  }
}
```

**Variables:**
```json
{
  "callId": "room-_+12129698870_abc123"
}
```

**Response:**
```json
{
  "data": {
    "getListenToken": {
      "token": "eyJhbGciOiJIUzI1...",
      "roomName": "room-_+12129698870_abc123",
      "serverUrl": "ws://54.198.5.168:7880"
    }
  }
}
```

The token grants:
- `canSubscribe: true` - Can hear the conversation
- `canPublish: false` - Cannot speak
- `hidden: false` - Visible in room (for audit)

---

## REST Endpoints

### Health Checks

#### GET /voice/health

Basic liveness check.

```bash
curl http://localhost:9090/voice/health
```

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2026-01-26T15:30:00.000Z"
}
```

#### GET /voice/health/ready

Detailed readiness check with dependency status.

```bash
curl http://localhost:9090/voice/health/ready
```

**Response:**
```json
{
  "status": "healthy",
  "timestamp": "2026-01-26T15:30:00.000Z",
  "version": "0.1.0",
  "uptime": 3600,
  "checks": {
    "redis": { "status": "healthy", "latencyMs": 2 },
    "mongodb": { "status": "healthy", "latencyMs": 5 },
    "livekit": { "status": "healthy", "latencyMs": 15 }
  }
}
```

---

### Webhooks

#### POST /voice/webhooks/twilio/inbound

Handle incoming Twilio calls (used when not using LiveKit SIP).

```bash
curl -X POST http://localhost:9090/voice/webhooks/twilio/inbound \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "CallSid=CA123&From=+15551234567&To=+15559876543"
```

#### POST /voice/webhooks/twilio/status

Handle Twilio call status callbacks.

```bash
curl -X POST http://localhost:9090/voice/webhooks/twilio/status \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "CallSid=CA123&CallStatus=completed&CallDuration=180"
```

#### POST /voice/webhooks/livekit

Handle LiveKit room events.

```bash
curl -X POST http://localhost:9090/voice/webhooks/livekit \
  -H "Content-Type: application/json" \
  -d '{"event":"participant_joined","room":{"name":"room-123"}}'
```

---

## GraphQL Types

### Enums

```graphql
enum CallOutcome {
  confirmed
  rescheduled
  cancelled
  no_answer
  failed
  in_progress
  voicemail
}

enum CallSentiment {
  positive
  neutral
  negative
}

enum CallDirection {
  inbound
  outbound
}

enum CallState {
  greeting
  identification
  intent_discovery
  action_execution
  confirmation
  farewell
}
```

### Types

```graphql
type ActiveCall {
  id: ID!
  callId: String!
  callerPhone: String!
  patientId: String
  patientName: String
  agentId: String!
  agentName: String!
  direction: CallDirection!
  startTime: String!
  duration: Int!
  state: CallState!
  lastTranscript: String
  conversationHistory: [ConversationTurn!]!
}

type HistoricalCall {
  id: ID!
  callId: String!
  callerPhone: String!
  patientName: String
  agentName: String!
  direction: CallDirection!
  startTime: String!
  endTime: String
  duration: Int!
  outcome: CallOutcome!
  sentiment: CallSentiment
  hasRecording: Boolean!
}

type CallDetail {
  id: ID!
  callId: String!
  callerPhone: String!
  patientName: String
  agentName: String!
  direction: CallDirection!
  startTime: String!
  endTime: String
  duration: Int!
  outcome: CallOutcome!
  sentiment: CallSentiment
  hasRecording: Boolean!
  audioUrl: String
  transcript: [TranscriptEntry!]!
  metrics: CallMetrics!
}

type TranscriptEntry {
  id: ID!
  timestamp: Float!
  speaker: String!
  text: String!
  confidence: Float
}

type CallMetrics {
  totalTokens: Int!
  avgLLMLatency: Float!
  avgTTSLatency: Float!
  avgSTTLatency: Float!
  turnCount: Int!
}

type ConversationTurn {
  role: String!
  content: String!
  timestamp: String!
}
```

---

## Error Handling

GraphQL errors follow the standard format:

```json
{
  "errors": [
    {
      "message": "Call not found",
      "locations": [{"line": 2, "column": 3}],
      "path": ["callDetail"],
      "extensions": {
        "code": "NOT_FOUND"
      }
    }
  ],
  "data": {
    "callDetail": null
  }
}
```

Common error codes:
- `NOT_FOUND` - Resource doesn't exist
- `UNAUTHENTICATED` - Invalid or missing authentication
- `FORBIDDEN` - Insufficient permissions
- `BAD_USER_INPUT` - Invalid input parameters
- `INTERNAL_SERVER_ERROR` - Server error

---

## Rate Limiting

Currently no rate limiting is implemented. For production, consider adding:
- Per-IP rate limiting for webhooks
- Per-user rate limiting for GraphQL queries

---

## Authentication

The API currently does not require authentication (development mode). For production:

1. **GraphQL**: Add JWT authentication via Apollo Server context
2. **Webhooks**: Validate Twilio request signatures
3. **LiveKit Tokens**: Tokens are already signed with the API secret

---

## WebSocket Connections

For real-time updates, the dashboard connects to LiveKit directly:

```typescript
import { Room } from 'livekit-client';

const room = new Room();
await room.connect(serverUrl, token);

room.on('trackSubscribed', (track) => {
  // Handle audio track
});
```

See the [Listen-In Debugging Guide](./debugging-listen-in.md) for WebRTC connectivity requirements.

# Infrastructure Monitor

Real-time visualization and monitoring of the voice infrastructure components.

## Overview

The Infrastructure Monitor provides a command center view of all voice infrastructure components, showing their status, connectivity, and health metrics in real-time.

```mermaid
flowchart TB
    subgraph ui["Infrastructure UI :3002"]
        Topology["Topology View"]
        Services["Services List"]
        Metrics["Metrics Display"]
    end

    subgraph health["Health Server :9090"]
        HealthAPI["/health/ready"]
        LiveAPI["/health/live"]
        MetricsAPI["/metrics"]
    end

    subgraph supervisor["Agent Supervisor"]
        Worker["Agent Worker"]
        Heartbeat["Heartbeat Monitor"]
    end

    ui -->|Poll 30s| HealthAPI
    HealthAPI -->|Check| MongoDB
    HealthAPI -->|Check| Redis
    HealthAPI -->|Check| LiveKit
    HealthAPI -->|Check| Deepgram
    HealthAPI -->|Check| Cartesia
    HealthAPI -->|Check| Groq
    Heartbeat -->|Update| health
```

## Components

### Infrastructure UI (`voice-infra-ui/`)

React-based dashboard using the same design system as voice-dashboard.

**Tech Stack:**
- React 19 + TypeScript
- Vite for bundling
- ReactFlow for node graph visualization
- StyleX for styling (runtime shim)
- react-aria-components for accessibility

**Running the UI:**
```bash
cd voice-infra-ui
pnpm install
pnpm dev
# Opens at http://localhost:3002
```

### Health Server (`src/health/`)

HTTP server exposing health check endpoints on port 9090.

**Endpoints:**

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Simple liveness check |
| `/health/ready` | GET | Full dependency health status |
| `/health/live` | GET | Active calls + memory usage |
| `/metrics` | GET | Prometheus-format metrics |

**Example Response (`/health/ready`):**
```json
{
  "overall": "healthy",
  "timestamp": "2026-01-28T00:12:38.545Z",
  "version": "0.1.0",
  "uptime": 3600,
  "components": {
    "mongodb": { "status": "ok", "latency": 12 },
    "redis": { "status": "ok", "latency": 3 },
    "livekit": { "status": "ok", "latency": 25 },
    "stt": { "status": "ok", "latency": 45, "provider": "deepgram" },
    "tts": { "status": "ok", "latency": 38, "provider": "cartesia" },
    "llm": { "status": "ok", "latency": 52, "provider": "groq" }
  }
}
```

**Status Codes:**
- `200` - Healthy or degraded (1-2 component failures)
- `503` - Unhealthy (3+ component failures)

## Infrastructure Nodes

The topology view displays these components:

| Node | Type | Environment | Description |
|------|------|-------------|-------------|
| Twilio PSTN | pstn | External | Telephony gateway |
| LiveKit SIP | sip | AWS | SIP-to-WebRTC bridge |
| LiveKit Server | livekit | AWS | Real-time audio infrastructure |
| Redis | redis | AWS | In-memory state store |
| MongoDB | mongodb | AWS | Persistent call history |
| MinIO / S3 | s3 | AWS | Recording storage |
| Apollo Server | graphql | Local | GraphQL API |
| Agent Worker | worker | Local | Voice agent process |
| Supervisor | supervisor | Local | Process manager |
| Deepgram STT | stt | External | Speech-to-text |
| Cartesia TTS | tts | External | Text-to-speech |
| Groq LLM | llm | External | Language model |

## Node Status

Each node displays:
- **Status**: Online (green), Offline (red), Degraded (yellow), Unknown (grey)
- **Environment**: Local (purple), AWS (orange), External (cyan)
- **Latency**: Response time in milliseconds
- **Actions**: Restart/Stop buttons for controllable services

## Edge Connections

Edges between nodes show data flow:
- **Solid green line**: Connected and healthy
- **Dashed red line**: Disconnected
- **Yellow line**: Degraded connection
- **Animated flow**: Active data transfer

## Configuration

**Environment Variables (`voice-infra-ui/.env`):**
```bash
# Health server URL
VITE_API_URL=http://localhost:9090

# Use mock data (for offline development)
VITE_USE_MOCK_DATA=false
```

## Integration with Agent Supervisor

The health server is automatically started by the agent supervisor:

```typescript
// workers/agent-supervisor.ts
await startHealthServer(9090);
```

Worker heartbeats update the health metrics:
```typescript
updateHealthMetrics(heartbeat.activeCalls, heartbeat.memory);
```

## Health Checks

Each component is checked independently:

| Component | Check Method |
|-----------|--------------|
| MongoDB | Connection state via mongoose |
| Redis | `PING` command latency |
| LiveKit | `listRooms()` API call |
| Deepgram | `/v1/projects` API validation |
| Cartesia | `/voices` API validation |
| Groq | `/v1/models` API validation |

## Prometheus Metrics

Available at `/metrics`:
```
# HELP voice_infra_up Whether the service is up
voice_infra_up 1

# HELP voice_infra_active_calls Number of active calls
voice_infra_active_calls 2

# HELP voice_infra_uptime_seconds Uptime in seconds
voice_infra_uptime_seconds 3600

# HELP voice_infra_component_status Component health (1=ok, 0=error)
voice_infra_component_status{component="mongodb"} 1
voice_infra_component_status{component="redis"} 1
voice_infra_component_status{component="livekit"} 1
voice_infra_component_status{component="stt"} 1
voice_infra_component_status{component="tts"} 1
voice_infra_component_status{component="llm"} 1
```

## Views

### Topology View
Interactive node graph showing all components and their connections. Nodes can be dragged to rearrange. Click to select and view details.

### Services View
List view of all services with status badges, descriptions, and latency metrics.

### Logs View (Planned)
Real-time log streaming from services.

### History View (Planned)
Deployment history and incident timeline.

### Settings View (Planned)
Configuration management for services.

## Development

**Project Structure:**
```
voice-infra-ui/
├── src/
│   ├── components/
│   │   ├── ui/           # Reusable components
│   │   ├── nodes/        # ReactFlow node components
│   │   └── layout/       # Header, Sidebar
│   ├── hooks/
│   │   └── useInfrastructure.ts  # Health polling
│   ├── types/
│   ├── tokens.stylex.ts  # Design tokens
│   └── App.tsx
├── package.json
└── vite.config.ts
```

**Adding a New Node:**

1. Add to `initialNodes` in `useInfrastructure.ts`
2. Add position in `nodePositions` in `InfrastructureGraph.tsx`
3. Add health check in `src/health/health.service.ts`
4. Add icon mapping in `InfrastructureNode.tsx`

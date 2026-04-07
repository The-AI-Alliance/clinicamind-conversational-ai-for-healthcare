# Plan: MongoDB Migration + Monitoring for Voice Dashboard

## Overview

Two goals:
1. **MongoDB Migration** - Dashboard reads from MongoDB (where agent persists calls) instead of Redis/S3
2. **Monitoring & Alerting** - Detect agent crashes and call failures with webhook notifications

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         AWS Amplify                              │
│                   (Dashboard Frontend)                           │
└──────────────────────────┬──────────────────────────────────────┘
                           │ GraphQL
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│                      EC2 (54.198.5.168)                          │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │  Dashboard  │  │   Voice     │  │   Docker    │              │
│  │   Server    │  │   Agent     │  │  Services   │              │
│  │  (port 4000)│  │   (PM2)     │  │             │              │
│  └──────┬──────┘  └──────┬──────┘  │ - LiveKit   │              │
│         │                │         │ - SIP       │              │
│         │                │         │ - Redis     │              │
│         └────────┬───────┘         │ - MongoDB   │              │
│                  ▼                 │ - MinIO     │              │
│         ┌─────────────┐            └─────────────┘              │
│         │   MongoDB   │◄───────────────────┘                    │
│         │  (calls)    │                                          │
│         └─────────────┘                                          │
└─────────────────────────────────────────────────────────────────┘
                           │
                           │ Webhook (on crash/failure)
                           ▼
                    ┌─────────────┐
                    │   Slack/    │
                    │   Discord   │
                    └─────────────┘
```

---

## Part 1: MongoDB Migration

### Current State
- Dashboard already has `mongodb.service.ts` that queries MongoDB
- Resolvers already use MongoDB for `callHistory`, `callDetail`, `dashboardStats`
- Redis used only for `activeCalls` (real-time)
- S3 used for audio recordings

### What's Working
The dashboard MongoDB service already exists and works. The issue is:
1. Dashboard server runs locally with SSH tunnel
2. Needs to run on EC2 alongside agent for production

### Files to Verify/Update

**1. Dashboard Server Config**
`voice-dashboard/server/.env.production`:
```
MONGODB_URL=mongodb://localhost:27017/clinicamind
REDIS_URL=redis://localhost:6379
S3_ENDPOINT=http://localhost:9000
LIVEKIT_URL=ws://localhost:7880
CORS_ORIGIN=https://your-amplify-domain.amplifyapp.com
```

**2. Expose Dashboard Server**
The GraphQL server (port 4000) needs to be accessible from Amplify.
Options:
- Run on EC2 with nginx reverse proxy + SSL
- Use AWS API Gateway + Lambda (more complex)

**3. Security Group**
Add rule for dashboard server:
- TCP 4000 (or 443 via nginx) from Amplify IPs or 0.0.0.0/0

---

## Part 2: Monitoring & Alerting

### Current Infrastructure
- **Logger**: Pino with structured JSON logging
- **Health Checks**: `/health`, `/health/ready`, `/health/live` on port 9090
- **Metrics**: Prometheus endpoint at `/metrics`
- **Supervisor**: Built-in crash detection in `agent-supervisor.ts`

### New: Webhook Alerting Service

**File**: `conversational-infra/src/observability/alerts.ts`

```typescript
// Alert functions to implement:
alertAgentCrash(reason, context)     // When PM2/supervisor detects crash
alertCallFailure(callId, error)      // When call fails (SIP error, agent error)
alertComponentDown(component, error) // When health check fails
alertHighLatency(metric, valueMs)    // When latency exceeds threshold
```

### Integration Points

**1. Agent Supervisor** (`workers/agent-supervisor.ts`)
- On worker exit with non-zero code → `alertAgentCrash()`
- On heartbeat timeout → `alertAgentCrash()`

**2. Call Handler** (`workers/livekit-agent.ts`)
- On uncaught error in entry() → `alertCallFailure()`
- On SIP connection failure → `alertCallFailure()`

**3. Health Server** (`src/health/health.server.ts`)
- On component status change to 'error' → `alertComponentDown()`

**4. PM2 Ecosystem** (new file)
`ecosystem.config.cjs`:
```javascript
module.exports = {
  apps: [{
    name: 'voice-agent',
    script: 'pnpm',
    args: 'agent:livekit:dev',
    max_memory_restart: '1G',
    error_file: 'logs/agent-error.log',
    out_file: 'logs/agent-out.log',
  }, {
    name: 'dashboard-server',
    script: 'pnpm',
    args: 'start',
    cwd: '../voice-dashboard/server',
    error_file: 'logs/dashboard-error.log',
    out_file: 'logs/dashboard-out.log',
  }]
};
```

---

## Implementation Steps

### Step 1: Create Alerting Service
- New file: `src/observability/alerts.ts`
- Support Slack and Discord webhooks via env vars
- Fire-and-forget (don't block on webhook failures)

### Step 2: Integrate Alerts into Agent
- Add alerts to supervisor crash handler
- Add alerts to call error paths
- Add alerts to health check failures

### Step 3: Create PM2 Ecosystem Config
- Configure both agent and dashboard server
- Set up log rotation
- Configure restart policies

### Step 4: Deploy Dashboard Server to EC2
- Copy voice-dashboard/server to EC2
- Configure .env.production
- Add to PM2 ecosystem
- Update security group for port 4000

### Step 5: Update Amplify Frontend
- Point GraphQL endpoint to EC2 public IP/domain
- Configure CORS in dashboard server

---

## Files to Create/Modify

| File | Action | Purpose |
|------|--------|---------|
| `conversational-infra/src/observability/alerts.ts` | Create | Webhook alerting |
| `conversational-infra/src/config/config.ts` | Modify | Add alerting env vars |
| `conversational-infra/workers/agent-supervisor.ts` | Modify | Add alert calls |
| `conversational-infra/workers/livekit-agent.ts` | Modify | Add call failure alerts |
| `conversational-infra/ecosystem.config.cjs` | Create | PM2 configuration |
| `voice-dashboard/server/.env.production` | Create | Production config |

---

## Environment Variables (New)

```bash
# Alerting (optional - alerts disabled if not set)
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...

# Alert thresholds
ALERT_LATENCY_THRESHOLD_MS=3000
ALERT_ON_CRASH=true
ALERT_ON_CALL_FAILURE=true
```

---

## Verification

### MongoDB Migration
1. Start dashboard server on EC2
2. Query callHistory from Amplify frontend
3. Verify all call metadata present (phone, duration, metrics)
4. Make test call → verify appears in dashboard

### Monitoring
1. Set SLACK_WEBHOOK_URL in .env
2. Kill agent process → verify Slack alert received
3. Simulate call failure → verify alert
4. Check health endpoint → verify component status

---

## Decisions

- **Dashboard Server**: Run on EC2 alongside agent (same instance)
- **Alerting**: Both Slack and Discord webhooks

---

## Deployment Checklist

### Phase 1: Alerting Service
- [ ] Create `src/observability/alerts.ts` with Slack/Discord webhooks
- [ ] Add alerting env vars to `src/config/config.ts`
- [ ] Integrate alerts into agent-supervisor.ts crash handler
- [ ] Add alerts for call failures in livekit-agent.ts
- [ ] Test locally with webhook URLs

### Phase 2: Dashboard Server on EC2
- [ ] Copy voice-dashboard/server to EC2
- [ ] Create .env.production with local MongoDB/Redis/S3 URLs
- [ ] Install dependencies with pnpm
- [ ] Add to PM2 ecosystem config
- [ ] Open security group for port 4000 (or use nginx + 443)

### Phase 3: Amplify Integration
- [ ] Update frontend GraphQL endpoint to EC2 IP/domain
- [ ] Configure CORS in dashboard server for Amplify domain
- [ ] Test end-to-end: Amplify → EC2 GraphQL → MongoDB

### Phase 4: Verification
- [ ] Make test call → verify in dashboard with full metadata
- [ ] Kill agent → verify Slack + Discord alerts received
- [ ] Check /health endpoint returns all components healthy

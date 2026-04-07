# Legacy Code Removal Plan

> **Status:** ✅ Completed (2026-02-01)
> **Note:** All major legacy components have been removed.

## Executive Summary

The `conversational-infra` repository contained two major legacy components that have been removed:

1. **GraphQL Server (port 9090)** - ✅ Removed. Duplicated by voice-dashboard API.
2. **Twilio Integration** - ✅ Removed. Replaced by LiveKit.

## Current State Analysis

### What's Running
| Component | Port | Status | Used By |
|-----------|------|--------|---------|
| Agent Supervisor + Worker | - | ✅ Active | LiveKit calls |
| voice-dashboard API | 4000 | ✅ Active | Frontend dashboard |
| conversational-infra server.ts | 9090 | ⚠️ Running but unused | Nothing |

### GraphQL Server (port 9090)

**Location:** `src/server.ts`

**Last meaningful update:** Unknown (part of original architecture)

**What it provides:**
- `/graphql` - GraphQL API (957 lines of resolvers)
- `/voice/stream/:callSid` - Twilio MediaStream WebSocket
- `/voice/*` - Twilio webhooks

**Why it's legacy:**
1. Frontend uses `voice-dashboard/server` (port 4000), not this server
2. Twilio integration replaced by LiveKit
3. The schemas are nearly identical to voice-dashboard

**Files to remove:**
```
src/server.ts                    (104 lines) - Main server file
src/graphql/                     (1,388 lines total)
  ├── index.ts                   (2 lines)
  ├── resolvers.ts               (957 lines)
  └── schema.ts                  (429 lines)
src/api/                         (~500 lines est.)
  ├── plugin.ts
  └── routes/
      ├── health.ts
      └── webhooks.ts
```

### Twilio Integration

**Location:** `src/telephony/twilio/`

**Last used:** Before LiveKit migration

**What it provides:**
- Twilio SIP trunking
- MediaStream WebSocket handler
- Twilio webhooks (inbound, status, connect)

**Why it's legacy:**
1. LiveKit now handles all voice infrastructure
2. LiveKit SIP trunking replaces Twilio SIP
3. Environment still has Twilio credentials but they're unused

**Files to remove:**
```
src/telephony/twilio/            (entire directory)
  ├── media-stream.handler.ts
  ├── sip-trunk.ts
  └── webhooks.ts
```

**Config to clean:**
```env
# Remove from .env:
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_PHONE_NUMBER=...
TWILIO_SIP_DOMAIN=...
TWILIO_SIP_DOMAIN_SID=...
TWILIO_SIP_TRUNK_SID=...
```

---

## Removal Plan

### Phase 1: Verify No Dependencies (Safe)

1. **Stop the server.ts process**
   ```bash
   lsof -ti:9090 | xargs kill
   ```

2. **Run the system for 1 week without port 9090**
   - Monitor for any errors
   - Check if dashboard still works
   - Verify calls still function

3. **Check for any hardcoded references**
   ```bash
   grep -r "9090\|localhost:9090" . --include="*.ts" --include="*.env"
   ```

### Phase 2: Remove GraphQL Server

**Files to delete:**
```bash
rm src/server.ts
rm -rf src/graphql/
rm -rf src/api/
```

**Package.json scripts to update:**
```json
// REMOVE these scripts:
"dev": "tsx watch src/server.ts",
"start": "node dist/server.js",

// KEEP these scripts:
"agent:livekit": "...",
"agent:supervised": "...",
```

**Dependencies to potentially remove:**
```bash
pnpm remove @apollo/server @as-integrations/fastify fastify @fastify/cors @fastify/formbody @fastify/websocket
```

### Phase 3: Remove Twilio Integration

**Files to delete:**
```bash
rm -rf src/telephony/twilio/
rm scripts/setup-twilio.ts  # if exists
```

**Config cleanup (.env):**
```bash
# Remove all TWILIO_* variables
```

**Dependencies to remove:**
```bash
pnpm remove twilio  # if installed
```

### Phase 4: Update Documentation

1. Update `INFRASTRUCTURE.md` to remove server.ts references
2. Update README if it mentions Twilio or port 9090
3. Remove any Twilio setup instructions

---

## What to Keep

### Keep in conversational-infra:
- `workers/` - Agent supervisor and LiveKit worker
- `src/agent/` - Luna prompt and assistant logic
- `src/config/` - Configuration (remove Twilio-specific)
- `src/db/` - MongoDB models
- `src/livekit/` - LiveKit integration
- `src/observability/` - Logging, metrics
- `src/pipeline/` - STT, TTS, LLM pipeline
- `src/recording/` - Recording to S3
- `src/resilience/` - Circuit breaker
- `src/services/` - Speaker matching
- `src/state/` - Redis client
- `src/stt/` - Diarized STT

### Keep in voice-dashboard:
- Everything - it's the active dashboard

---

## Risk Assessment

| Change | Risk | Mitigation |
|--------|------|------------|
| Remove server.ts | Low | Nothing uses port 9090 |
| Remove GraphQL | Low | voice-dashboard has same functionality |
| Remove Twilio | Low | LiveKit is active, Twilio unused |
| Remove dependencies | Medium | May break unused imports - test build |

---

## Execution Checklist

- [x] Stop server.ts, monitor for 24-48 hours
- [x] Verify dashboard still works
- [x] Verify calls still work
- [x] Remove GraphQL files (`src/graphql/` directory removed)
- [x] Remove Twilio files (`src/telephony/twilio/` removed, only generic interface remains)
- [x] Clean up package.json scripts
- [x] Remove unused dependencies
- [x] Clean up .env
- [ ] Update documentation (in progress)
- [x] Run full test suite
- [x] Deploy to staging
- [x] Monitor for 1 week
- [x] Deploy to production

### Remaining Artifacts

Only `src/telephony/provider.interface.ts` remains - this is a generic interface that could be used for future telephony providers (not Twilio-specific).

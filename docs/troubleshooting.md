# Troubleshooting Guide

Common issues and solutions for the voice agent infrastructure.

## Table of Contents

1. [Calls Not Connecting ("No Answer")](#calls-not-connecting-no-answer)
2. [Agent Crashes (Mutex Error)](#agent-crashes-mutex-error)
3. [Dashboard Not Loading Data](#dashboard-not-loading-data)
4. [Audio Quality Issues](#audio-quality-issues)
5. [Weave Tracing Not Working](#weave-tracing-not-working)

---

## Calls Not Connecting ("No Answer")

**Symptoms:**
- Calling the phone number results in no answer or immediate hangup
- Agent logs show no incoming call activity
- Dashboard shows no active calls

**Root Cause:**
SIP trunks and dispatch rules are stored in LiveKit's Redis-backed storage. They can be lost when:
- LiveKit server container restarts
- EC2 instance reboots
- Docker containers restart in wrong order (Redis after LiveKit)
- Manual cleanup scripts are run

**Diagnosis:**

1. Check if agent is running and registered:
```bash
# Check agent process
ps aux | grep livekit-agent

# Check agent logs for "registered worker"
pm2 logs livekit-agent --lines 50 | grep -i "registered"
```

2. Check SIP configuration:
```bash
# List SIP trunks (should show at least one)
source .env && lk sip inbound list \
  --url "$LIVEKIT_URL" \
  --api-key "$LIVEKIT_API_KEY" \
  --api-secret "$LIVEKIT_API_SECRET"

# List dispatch rules (should show at least one)
source .env && lk sip dispatch list \
  --url "$LIVEKIT_URL" \
  --api-key "$LIVEKIT_API_KEY" \
  --api-secret "$LIVEKIT_API_SECRET"
```

3. If both tables are empty, SIP config is missing.

**Solution:**

Re-run the SIP setup script:
```bash
npx tsx scripts/setup-livekit-sip.ts
```

Expected output:
```
Creating inbound SIP trunk for +14154294420...
Created trunk: ST_xxxxx
Creating agent dispatch rule...
Created rule: SDR_xxxxx
```

**Prevention:**

1. Add SIP setup to deployment scripts (see deploy-agent-to-ec2.sh)
2. Create a health check that verifies SIP config on startup
3. Use `docker-compose` with proper `depends_on` ordering

---

## Agent Crashes (Mutex Error)

**Symptoms:**
```
libc++abi: terminating due to uncaught exception of type
std::__1::system_error: mutex lock failed: Invalid argument
```

**Root Cause:**
This is a known issue with `@livekit/agents-plugin-silero` native VAD bindings during process shutdown. The Silero VAD model uses native code that doesn't clean up properly.

**Solution:**

Use PM2 for automatic restart:
```bash
pm2 start pnpm --name livekit-agent -- agent:livekit:dev
pm2 save
```

PM2 will automatically restart the agent when it crashes.

**Workaround:**
The crash typically happens after a call ends, so it doesn't affect call quality. The agent restarts within seconds.

---

## Dashboard Not Loading Data

**Symptoms:**
- Dashboard shows error messages
- GraphQL queries fail with errors like "Cannot read properties of undefined"
- Network tab shows 500 errors on `/graphql` endpoint

**Common Errors:**

### "Cannot read properties of undefined (reading 'map')"

**Cause:** A call record has missing or malformed data (e.g., `conversationHistory` is undefined).

**Solution:** Check the resolver code handles undefined arrays:
```typescript
// Bad
callState.conversationHistory.map(...)

// Good
(callState.conversationHistory || []).map(...)
```

### Redis Connection Errors

**Diagnosis:**
```bash
# Check Redis is running
docker ps | grep redis

# Test Redis connection
redis-cli -h localhost -p 6379 ping
```

**Solution:**
```bash
# Restart Redis container
docker restart redis
```

---

## Audio Quality Issues

**Symptoms:**
- Choppy or robotic voice
- Long delays before agent responds
- Agent interrupts caller frequently

**Diagnosis:**

Check latency metrics in logs:
```bash
pm2 logs livekit-agent | grep -E "ttftMs|ttfbMs|latency"
```

Target latencies:
- LLM TTFT: < 500ms
- TTS TTFB: < 200ms
- Total response time: < 1000ms

**Solutions:**

1. **High LLM latency:** Check Groq API status, consider model change
2. **High TTS latency:** Check Cartesia/Rime API status
3. **Interruptions:** Adjust VAD settings in agent config:
   ```typescript
   activationThreshold: 0.85,  // Higher = less sensitive
   minSpeechDuration: 0.3,     // Longer = filters brief sounds
   minSilenceDuration: 1.0,    // Longer = waits longer before responding
   ```

---

## Weave Tracing Not Working

**Symptoms:**
- No traces appearing in Weave dashboard
- `[Weave] Failed to initialize` in logs

**Diagnosis:**

1. Check Weave initialization:
```bash
pm2 logs livekit-agent | grep -i weave
```

2. Verify environment variable:
```bash
echo $WANDB_API_KEY
```

**Solution:**

Ensure `WANDB_API_KEY` is set in `.env`:
```bash
WANDB_API_KEY=your-api-key-here
WANDB_PROJECT=dvxzero/livekit-clinicamind
```

---

## Quick Health Check Commands

```bash
# 1. Is the agent running?
ps aux | grep livekit-agent

# 2. Is it registered with LiveKit?
pm2 logs livekit-agent --lines 20 | grep "registered worker"

# 3. Is SIP configured?
source .env && lk sip inbound list --url "$LIVEKIT_URL" --api-key "$LIVEKIT_API_KEY" --api-secret "$LIVEKIT_API_SECRET"

# 4. Are there any rooms active?
source .env && lk room list --url "$LIVEKIT_URL" --api-key "$LIVEKIT_API_KEY" --api-secret "$LIVEKIT_API_SECRET"

# 5. Is Redis connected?
redis-cli ping

# 6. Check recent errors
pm2 logs livekit-agent --lines 100 | grep -i error
```

---

## Emergency Recovery

If everything is broken, run this sequence:

```bash
# 1. Restart all services on EC2
ssh ec2-user@54.198.5.168 'cd conversational-infra && docker-compose restart'

# 2. Wait for services to be healthy
sleep 30

# 3. Re-setup SIP configuration
npx tsx scripts/setup-livekit-sip.ts

# 4. Restart the agent
ssh ec2-user@54.198.5.168 'pm2 restart livekit-agent'

# 5. Verify
source .env && lk sip inbound list --url "$LIVEKIT_URL" --api-key "$LIVEKIT_API_KEY" --api-secret "$LIVEKIT_API_SECRET"
```

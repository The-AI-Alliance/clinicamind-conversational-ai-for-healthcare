# Game Plan: Mastra + Langfuse Migration

## TL;DR

Replace Weave with Langfuse for observability, and refactor LLM layer to use Mastra framework. LiveKit Agents stays for telephony/voice.

## Current Stack
- **Voice**: LiveKit Agents (SIP, STT, TTS, VAD, Krisp)
- **LLM**: Custom adapters (GroqLLMAdapter, MastraLLMAdapter using Anthropic SDK)
- **Tracing**: Weave (W&B) - blocking issues, not voice-optimized
- **State**: Custom ConversationStateMachine

## Target Stack
- **Voice**: LiveKit Agents (unchanged)
- **LLM**: Mastra framework (`@mastra/core`)
- **Tracing**: Langfuse (via `@mastra/langfuse`)
- **State**: Mastra workflows

---

## Phase 1: Langfuse Self-Hosted Setup (Day 1-3)

### Infrastructure Decision

**Option A: Upgrade existing EC2 (simpler)**
- Upgrade t3.medium → t3.xlarge (4 cores, 16GB RAM)
- Run Langfuse alongside existing services
- Cost: ~$120/mo additional

**Option B: Separate EC2 (recommended for production)**
- New t3.xlarge instance for Langfuse
- Better isolation, easier scaling
- Cost: ~$120/mo

### Tasks

#### 1. Prepare EC2
```bash
# SSH to EC2
ssh ec2-user@convo-infra.dev.clinicamind.com

# If upgrading instance, do via AWS Console first (stop, change type, start)
```

#### 2. Create Langfuse directory
```bash
mkdir -p ~/langfuse && cd ~/langfuse
```

#### 3. Create docker-compose.yml
```bash
cat > docker-compose.yml << 'EOF'
services:
  langfuse-worker:
    image: docker.io/langfuse/langfuse-worker:3
    restart: always
    depends_on:
      langfuse-postgres:
        condition: service_healthy
      langfuse-redis:
        condition: service_healthy
      clickhouse:
        condition: service_healthy
    environment: &langfuse-env
      DATABASE_URL: postgresql://langfuse:CHANGE_THIS_PASSWORD@langfuse-postgres:5432/langfuse
      SALT: CHANGE_THIS_RANDOM_32_CHARS
      ENCRYPTION_KEY: CHANGE_THIS_64_HEX_CHARS
      NEXTAUTH_URL: https://langfuse.convo-infra.dev.clinicamind.com
      NEXTAUTH_SECRET: CHANGE_THIS_SECRET
      CLICKHOUSE_MIGRATION_URL: clickhouse://clickhouse:9000
      CLICKHOUSE_URL: http://clickhouse:8123
      CLICKHOUSE_USER: langfuse
      CLICKHOUSE_PASSWORD: CHANGE_THIS_CLICKHOUSE_PASSWORD
      # Use existing MinIO
      LANGFUSE_S3_EVENT_UPLOAD_BUCKET: langfuse
      LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT: http://host.docker.internal:9000
      LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID: minioadmin
      LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY: minioadmin
      LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE: true
      LANGFUSE_S3_MEDIA_UPLOAD_BUCKET: langfuse
      LANGFUSE_S3_MEDIA_UPLOAD_ENDPOINT: http://host.docker.internal:9000
      LANGFUSE_S3_MEDIA_UPLOAD_ACCESS_KEY_ID: minioadmin
      LANGFUSE_S3_MEDIA_UPLOAD_SECRET_ACCESS_KEY: minioadmin
      LANGFUSE_S3_MEDIA_UPLOAD_FORCE_PATH_STYLE: true
      REDIS_HOST: langfuse-redis
      REDIS_PORT: 6379
      REDIS_AUTH: CHANGE_THIS_REDIS_PASSWORD
      TELEMETRY_ENABLED: false

  langfuse-web:
    image: docker.io/langfuse/langfuse:3
    restart: always
    depends_on:
      langfuse-postgres:
        condition: service_healthy
      langfuse-redis:
        condition: service_healthy
      clickhouse:
        condition: service_healthy
    ports:
      - "3100:3000"
    environment:
      <<: *langfuse-env
      # Auto-create org/project/user on first start
      LANGFUSE_INIT_ORG_NAME: ClinicaMind
      LANGFUSE_INIT_PROJECT_NAME: voice-agent
      LANGFUSE_INIT_PROJECT_PUBLIC_KEY: pk-lf-voice-agent
      LANGFUSE_INIT_PROJECT_SECRET_KEY: sk-lf-CHANGE_THIS_SECRET_KEY
      LANGFUSE_INIT_USER_EMAIL: david@clinicamind.com
      LANGFUSE_INIT_USER_NAME: David
      LANGFUSE_INIT_USER_PASSWORD: CHANGE_THIS_PASSWORD

  clickhouse:
    image: docker.io/clickhouse/clickhouse-server
    restart: always
    user: "101:101"
    environment:
      CLICKHOUSE_DB: default
      CLICKHOUSE_USER: langfuse
      CLICKHOUSE_PASSWORD: CHANGE_THIS_CLICKHOUSE_PASSWORD
    volumes:
      - langfuse_clickhouse_data:/var/lib/clickhouse
    healthcheck:
      test: wget --no-verbose --tries=1 --spider http://localhost:8123/ping || exit 1
      interval: 5s
      timeout: 5s
      retries: 10

  langfuse-redis:
    image: docker.io/redis:7
    restart: always
    command: --requirepass CHANGE_THIS_REDIS_PASSWORD --maxmemory-policy noeviction
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "CHANGE_THIS_REDIS_PASSWORD", "ping"]
      interval: 3s
      timeout: 10s
      retries: 10

  langfuse-postgres:
    image: docker.io/postgres:17
    restart: always
    environment:
      POSTGRES_USER: langfuse
      POSTGRES_PASSWORD: CHANGE_THIS_PASSWORD
      POSTGRES_DB: langfuse
    volumes:
      - langfuse_postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U langfuse"]
      interval: 3s
      timeout: 3s
      retries: 10

volumes:
  langfuse_postgres_data:
  langfuse_clickhouse_data:
EOF
```

#### 4. Generate secure passwords
```bash
# Generate passwords and update docker-compose.yml
SALT=$(openssl rand -hex 16)
ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
PG_PASSWORD=$(openssl rand -hex 16)
REDIS_PASSWORD=$(openssl rand -hex 16)
CLICKHOUSE_PASSWORD=$(openssl rand -hex 16)
SECRET_KEY=$(openssl rand -hex 32)

echo "Update these in docker-compose.yml:"
echo "SALT: $SALT"
echo "ENCRYPTION_KEY: $ENCRYPTION_KEY"
echo "NEXTAUTH_SECRET: $NEXTAUTH_SECRET"
echo "PG_PASSWORD: $PG_PASSWORD"
echo "REDIS_PASSWORD: $REDIS_PASSWORD"
echo "CLICKHOUSE_PASSWORD: $CLICKHOUSE_PASSWORD"
echo "SECRET_KEY: sk-lf-$SECRET_KEY"
```

#### 5. Create MinIO bucket for Langfuse
```bash
docker exec minio mc mb local/langfuse --ignore-existing
```

#### 6. Start Langfuse
```bash
cd ~/langfuse
docker compose up -d
# Wait 2-3 minutes for initialization
docker compose logs -f langfuse-web
```

#### 7. Add nginx proxy for Langfuse
```bash
# Add to /etc/nginx/conf.d/langfuse.conf
sudo tee /etc/nginx/conf.d/langfuse.conf << 'EOF'
server {
    listen 443 ssl;
    server_name langfuse.convo-infra.dev.clinicamind.com;

    ssl_certificate /etc/letsencrypt/live/convo-infra.dev.clinicamind.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/convo-infra.dev.clinicamind.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF

sudo nginx -t && sudo systemctl reload nginx
```

#### 8. Add DNS record
- Add A record: `langfuse.convo-infra.dev.clinicamind.com` → EC2 IP

#### 9. Get SSL cert for subdomain
```bash
sudo certbot certonly --nginx -d langfuse.convo-infra.dev.clinicamind.com
```

### Environment Variables for Agent
```env
LANGFUSE_PUBLIC_KEY=pk-lf-voice-agent
LANGFUSE_SECRET_KEY=sk-lf-YOUR_SECRET_KEY
LANGFUSE_BASE_URL=https://langfuse.convo-infra.dev.clinicamind.com
```

### Validation
- [ ] Langfuse UI accessible at https://langfuse.convo-infra.dev.clinicamind.com
- [ ] Can log in with initial user credentials
- [ ] API keys work (test trace from agent)

---

## Phase 2: Mastra Installation (Day 2-3)

### Tasks
- [ ] Install packages:
  ```bash
  pnpm add @mastra/core @mastra/langfuse zod
  ```
- [ ] Create `src/agent/mastra/index.ts`:
  ```typescript
  import { Mastra } from "@mastra/core";
  import { LangfuseExporter } from "@mastra/langfuse";

  export const mastra = new Mastra({
    observability: {
      configs: {
        langfuse: {
          serviceName: "voice-agent",
          exporters: [
            new LangfuseExporter({
              publicKey: process.env.LANGFUSE_PUBLIC_KEY!,
              secretKey: process.env.LANGFUSE_SECRET_KEY!,
              baseUrl: process.env.LANGFUSE_BASE_URL,
              realtime: true,
            }),
          ],
        },
      },
    },
  });
  ```

### Validation
- [ ] Mastra initializes without errors
- [ ] Langfuse exporter connects

---

## Phase 3: Define Luna Agent (Day 3-4)

### Tasks
- [ ] Create `src/agent/mastra/luna-agent.ts`:
  ```typescript
  import { mastra } from "./index";
  import { createTool } from "@mastra/core/tools";
  import { z } from "zod";

  const confirmAppointment = createTool({
    name: "confirm_appointment",
    description: "Confirm the appointment",
    parameters: z.object({
      confirmed: z.boolean(),
    }),
    execute: async ({ confirmed }) => ({ success: true, confirmed }),
  });

  const endCall = createTool({
    name: "end_call",
    description: "End the call politely",
    parameters: z.object({
      reason: z.string(),
    }),
    execute: async ({ reason }) => ({ endCall: true, reason }),
  });

  export const lunaAgent = mastra.agent({
    name: "luna",
    model: {
      provider: "ANTHROPIC",
      name: "claude-3-5-haiku-20241022",
    },
    instructions: `You are Luna, a friendly medical office assistant...`,
    tools: [confirmAppointment, endCall],
  });
  ```

### Validation
- [ ] Agent can generate responses in isolation
- [ ] Traces appear in Langfuse dashboard
- [ ] Tool calls work

---

## Phase 4: Integration with LiveKit (Day 4-6)

### Tasks
- [ ] Add feature flag to `.env`:
  ```env
  ORCHESTRATION_ENGINE=mastra  # or 'legacy'
  ```
- [ ] Modify `workers/livekit-agent.ts`:
  ```typescript
  import { lunaAgent } from "../src/agent/mastra/luna-agent";

  // In response handler
  if (process.env.ORCHESTRATION_ENGINE === "mastra") {
    const response = await lunaAgent.generate({
      input: userMessage,
      context: { phase, patient, appointment },
    });
    // Stream to TTS
    for await (const chunk of response.textStream) {
      assistant.say(chunk);
    }
  } else {
    // Legacy path
  }
  ```

### Validation
- [ ] Make test call with `ORCHESTRATION_ENGINE=mastra`
- [ ] Luna responds correctly
- [ ] Traces show in Langfuse with latency metrics
- [ ] Compare latency to legacy path

---

## Phase 5: Parallel Running (Day 6-8)

### Tasks
- [ ] Run both Weave and Langfuse tracing:
  ```env
  TRACING_PROVIDER=both
  ```
- [ ] Compare data in both dashboards
- [ ] Verify Langfuse captures:
  - [ ] LLM TTFT (time to first token)
  - [ ] Token usage (prompt + completion)
  - [ ] Call duration
  - [ ] Turn count
  - [ ] Tool calls

### Validation
- [ ] Langfuse data matches Weave data
- [ ] No performance regression

---

## Phase 6: Cleanup (Day 8-10)

### Tasks
- [ ] Remove Weave:
  ```bash
  pnpm remove weave
  ```
- [ ] Delete files:
  - `src/observability/weave.ts`
  - `src/agent/orchestration/groq-adapter.ts`
  - `src/agent/orchestration/mastra-adapter.ts` (the old one)
  - `src/agent/orchestration/llm-adapter.factory.ts`
  - `src/agent/orchestration/llm-adapter.interface.ts`
- [ ] Remove env vars:
  ```env
  # Remove these
  WANDB_API_KEY=...
  WANDB_PROJECT=...
  ```
- [ ] Update documentation

### Validation
- [ ] Clean build with no Weave references
- [ ] All tests pass
- [ ] Production calls work

---

## Phase 7: Prompt Management (Day 10+)

### Tasks
- [ ] Import Luna system prompt to Langfuse
- [ ] Set up prompt versioning
- [ ] Use Langfuse prompt in agent:
  ```typescript
  import { withLangfusePrompt } from "@mastra/langfuse";

  export const lunaAgent = mastra.agent({
    name: "luna",
    tracingOptions: {
      langfuseOptions: withLangfusePrompt({
        name: "luna-system-prompt",
        version: 1,
      }),
    },
    // ...
  });
  ```

---

## Key Files to Modify

| File | Action |
|------|--------|
| `package.json` | Add @mastra/core, @mastra/langfuse; Remove weave |
| `.env` | Add LANGFUSE_*, ORCHESTRATION_ENGINE |
| `src/agent/mastra/index.ts` | NEW - Mastra initialization |
| `src/agent/mastra/luna-agent.ts` | NEW - Agent definition |
| `workers/livekit-agent.ts` | Modify to use Mastra agent |
| `src/observability/weave.ts` | DELETE |
| `src/agent/orchestration/*.ts` | DELETE (all adapter files) |

---

## Success Criteria

1. **Langfuse shows traces** with TTFB, tokens, latency
2. **Latency unchanged** or improved vs current stack
3. **Tool calling works** (confirm, reschedule, end_call)
4. **Zero Weave code** remains
5. **Prompts versioned** in Langfuse

---

## Reference Docs

- `docs/langfuse-migration.md` - Detailed migration plan
- `docs/agent-stack-architecture.md` - Full architecture diagram
- https://mastra.ai/docs - Mastra documentation
- https://mastra.ai/reference/observability/tracing/exporters/langfuse - Langfuse exporter
- https://langfuse.com/docs - Langfuse documentation

---

## Commands Cheat Sheet

```bash
# Install
pnpm add @mastra/core @mastra/langfuse zod

# Remove Weave
pnpm remove weave

# Test locally
ORCHESTRATION_ENGINE=mastra pnpm agent:livekit:dev

# Deploy agent
scp workers/livekit-agent.ts ec2-user@convo-infra.dev.clinicamind.com:~/conversational-infra/workers/
ssh ec2-user@convo-infra.dev.clinicamind.com "cd ~/conversational-infra && pnpm build && pm2 restart livekit-agent"

# Langfuse self-hosted commands
ssh ec2-user@convo-infra.dev.clinicamind.com

# Start/stop Langfuse
cd ~/langfuse && docker compose up -d
cd ~/langfuse && docker compose down

# View Langfuse logs
cd ~/langfuse && docker compose logs -f langfuse-web

# Upgrade Langfuse
cd ~/langfuse && docker compose down && docker compose pull && docker compose up -d

# Check Langfuse status
cd ~/langfuse && docker compose ps
```

## Resource Requirements

| Component | CPU | RAM | Storage |
|-----------|-----|-----|---------|
| Langfuse Web | 1 core | 2GB | - |
| Langfuse Worker | 1 core | 2GB | - |
| ClickHouse | 1 core | 4GB | 50GB+ |
| PostgreSQL | 0.5 core | 1GB | 10GB |
| Redis | 0.5 core | 512MB | - |
| **Total Langfuse** | **4 cores** | **10GB** | **60GB** |
| **Existing services** | 2 cores | 4GB | 20GB |
| **Recommended EC2** | **t3.xlarge** | **16GB** | **100GB** |

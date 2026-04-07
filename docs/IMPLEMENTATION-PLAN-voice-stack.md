# Implementation Plan: Voice Agent Stack - Mastra + LlamaStack + Langfuse

## Executive Summary

Build a layered AI stack:
- **LiveKit Agents** → Voice/telephony (SIP, STT, TTS)
- **Mastra** → Agent orchestration, workflows, tool handling
- **LlamaStack** → Inference gateway (model abstraction)
- **Langfuse** → Observability (self-hosted)

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           VOICE AGENT STACK                                  │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐ │
│  │               LiveKit Agents (Node.js/TypeScript)                      │ │
│  │  ┌─────────────┐                              ┌─────────────┐          │ │
│  │  │   Deepgram  │                              │  Cartesia   │          │ │
│  │  │   STT       │───┐                    ┌────►│  TTS        │          │ │
│  │  └─────────────┘   │                    │     └─────────────┘          │ │
│  │                    │                    │                              │ │
│  │                    ▼                    │                              │ │
│  │  ┌──────────────────────────────────────────────────────────────────┐  │ │
│  │  │                         MASTRA                                   │  │ │
│  │  │  ┌────────────────────────────────────────────────────────────┐  │  │ │
│  │  │  │  Agent: Luna                                               │  │  │ │
│  │  │  │  - System prompt (Langfuse managed)                        │  │  │ │
│  │  │  │  - Tools: confirm, reschedule, cancel, end_call            │  │  │ │
│  │  │  │  - Workflows: greeting → verification → confirmation       │  │  │ │
│  │  │  └────────────────────────────────────────────────────────────┘  │  │ │
│  │  │                              │                                   │  │ │
│  │  │                              │ generate()                        │  │ │
│  │  │                              ▼                                   │  │ │
│  │  │  ┌────────────────────────────────────────────────────────────┐  │  │ │
│  │  │  │  LlamaStack Provider (custom Mastra provider)              │  │  │ │
│  │  │  │  - Translates Mastra calls to LlamaStack Inference API     │  │  │ │
│  │  │  └────────────────────────────────────────────────────────────┘  │  │ │
│  │  └──────────────────────────────────────────────────────────────────┘  │ │
│  └────────────────────────────────────────────────────────────────────────┘ │
│                              │                                               │
│                              │ llama-stack-client                            │
│                              ▼                                               │
│  ┌────────────────────────────────────────────────────────────────────────┐ │
│  │               LlamaStack Server (Python - Inference Gateway)           │ │
│  │  ┌──────────────────────────────────────────────────────────────────┐  │ │
│  │  │ Inference Providers:                                              │  │ │
│  │  │  • Groq (default - fast)                                          │  │ │
│  │  │  • Ollama (local dev)                                             │  │ │
│  │  │  • vLLM (self-hosted production)                                  │  │ │
│  │  │  • Anthropic (Claude fallback)                                    │  │ │
│  │  └──────────────────────────────────────────────────────────────────┘  │ │
│  │  ┌──────────────────────────────────────────────────────────────────┐  │ │
│  │  │ Telemetry: OpenTelemetry → Langfuse OTLP                         │  │ │
│  │  └──────────────────────────────────────────────────────────────────┘  │ │
│  └────────────────────────────────────────────────────────────────────────┘ │
│                              │                                               │
│                              │ OTLP traces                                   │
│                              ▼                                               │
│  ┌────────────────────────────────────────────────────────────────────────┐ │
│  │               Langfuse (Self-Hosted)                                   │ │
│  │  - Mastra traces (@mastra/langfuse)                                    │ │
│  │  - LlamaStack traces (OTLP)                                            │ │
│  │  - Prompt versioning & A/B testing                                     │ │
│  └────────────────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Layer Responsibilities

| Layer | Technology | Responsibility |
|-------|------------|----------------|
| **Voice** | LiveKit Agents | SIP, STT (Deepgram), TTS (Cartesia), VAD, Krisp |
| **Orchestration** | Mastra | Agent definition, tools, workflows, memory |
| **Inference** | LlamaStack | Model abstraction, provider switching |
| **Observability** | Langfuse | Tracing, metrics, prompt management |

## Why This Architecture

1. **Mastra** handles agent logic (tools, workflows, memory) in TypeScript
2. **LlamaStack** provides model abstraction - switch Groq → Ollama via config
3. **Dual tracing** - Mastra native to Langfuse + LlamaStack OTEL to Langfuse
4. **Future-proof** - Add RAG (LlamaStack VectorIO), safety (Llama Guard) later

## Data Flow

```
Phone Call
    │
    ▼
LiveKit Agents (SIP)
    │
    ▼
Deepgram STT → Text
    │
    ▼
Mastra Agent (Luna)
    │
    ├─── Tool Call? ──► Execute tool (confirm/reschedule/cancel)
    │                        │
    │                        ▼
    │                   Tool Result
    │                        │
    │◄───────────────────────┘
    │
    ▼
Mastra → LlamaStack Provider
    │
    ▼
LlamaStack Server (Inference API)
    │
    ├─── Groq (llama-3.3-70b-versatile)
    │    └─── OpenTelemetry → Langfuse
    │
    ▼
Streaming Response
    │
    ▼
Mastra (@mastra/langfuse) ──► Langfuse
    │
    ▼
LiveKit Agents
    │
    ▼
Cartesia TTS → Audio
    │
    ▼
Phone Call
```

---

## Branch Strategy

Implementation is split into three feature branches:

| Branch | Scope | Dependencies |
|--------|-------|--------------|
| `feat/langfuse` | Self-hosted Langfuse deployment on EC2 | None |
| `feat/llamastack` | LlamaStack server deployment on EC2 | `feat/langfuse` (for OTLP endpoint) |
| `feat/mastra` | Mastra agent code + LiveKit integration | `feat/langfuse`, `feat/llamastack` |

---

## Branch: feat/langfuse

### Scope
Deploy self-hosted Langfuse v3 on EC2 with nginx proxy.

### Files to Create (on EC2)
- `~/langfuse/docker-compose.yml` - Langfuse stack
- `/etc/nginx/conf.d/langfuse.conf` - Nginx proxy

### Tasks

#### 1. Create Langfuse Directory
```bash
ssh ec2-user@convo-infra.dev.clinicamind.com
mkdir -p ~/langfuse && cd ~/langfuse
```

#### 2. Create docker-compose.yml
```yaml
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
      DATABASE_URL: postgresql://langfuse:${PG_PASSWORD}@langfuse-postgres:5432/langfuse
      SALT: ${SALT}
      ENCRYPTION_KEY: ${ENCRYPTION_KEY}
      NEXTAUTH_URL: https://langfuse.convo-infra.dev.clinicamind.com
      NEXTAUTH_SECRET: ${NEXTAUTH_SECRET}
      CLICKHOUSE_MIGRATION_URL: clickhouse://clickhouse:9000
      CLICKHOUSE_URL: http://clickhouse:8123
      CLICKHOUSE_USER: langfuse
      CLICKHOUSE_PASSWORD: ${CLICKHOUSE_PASSWORD}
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
      REDIS_AUTH: ${REDIS_PASSWORD}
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
      LANGFUSE_INIT_ORG_NAME: ClinicaMind
      LANGFUSE_INIT_PROJECT_NAME: voice-agent
      LANGFUSE_INIT_PROJECT_PUBLIC_KEY: pk-lf-voice-agent
      LANGFUSE_INIT_PROJECT_SECRET_KEY: ${LANGFUSE_SECRET_KEY}
      LANGFUSE_INIT_USER_EMAIL: david@clinicamind.com
      LANGFUSE_INIT_USER_NAME: David
      LANGFUSE_INIT_USER_PASSWORD: ${LANGFUSE_USER_PASSWORD}

  clickhouse:
    image: docker.io/clickhouse/clickhouse-server
    restart: always
    user: "101:101"
    environment:
      CLICKHOUSE_DB: default
      CLICKHOUSE_USER: langfuse
      CLICKHOUSE_PASSWORD: ${CLICKHOUSE_PASSWORD}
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
    command: --requirepass ${REDIS_PASSWORD} --maxmemory-policy noeviction
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 3s
      timeout: 10s
      retries: 10

  langfuse-postgres:
    image: docker.io/postgres:17
    restart: always
    environment:
      POSTGRES_USER: langfuse
      POSTGRES_PASSWORD: ${PG_PASSWORD}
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
```

#### 3. Generate Secrets
```bash
cat > .env << EOF
SALT=$(openssl rand -hex 16)
ENCRYPTION_KEY=$(openssl rand -hex 32)
NEXTAUTH_SECRET=$(openssl rand -hex 32)
PG_PASSWORD=$(openssl rand -hex 16)
REDIS_PASSWORD=$(openssl rand -hex 16)
CLICKHOUSE_PASSWORD=$(openssl rand -hex 16)
LANGFUSE_SECRET_KEY=sk-lf-$(openssl rand -hex 32)
LANGFUSE_USER_PASSWORD=$(openssl rand -base64 12)
EOF

echo "Save these credentials securely!"
cat .env
```

#### 4. Create MinIO Bucket
```bash
docker exec minio mc mb local/langfuse --ignore-existing
```

#### 5. Start Langfuse
```bash
cd ~/langfuse
docker compose up -d
docker compose logs -f langfuse-web
```

#### 6. Add Nginx Proxy
```nginx
# /etc/nginx/conf.d/langfuse.conf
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
```

#### 7. DNS & SSL
```bash
# Add DNS A record: langfuse.convo-infra.dev.clinicamind.com → EC2 IP
sudo certbot certonly --nginx -d langfuse.convo-infra.dev.clinicamind.com
sudo nginx -t && sudo systemctl reload nginx
```

### Validation Checklist
- [ ] Langfuse UI at https://langfuse.convo-infra.dev.clinicamind.com
- [ ] Can log in with initial credentials
- [ ] OTLP endpoint available at `/api/public/otel`
- [ ] API keys generated and working

---

## Branch: feat/llamastack

### Scope
Deploy LlamaStack server on EC2 with Groq provider and OTLP telemetry.

### Files to Create (on EC2)
- `~/llamastack/run.yaml` - LlamaStack configuration
- `~/llamastack/docker-compose.yml` - Container orchestration

### Tasks

#### 1. Create LlamaStack Directory
```bash
ssh ec2-user@convo-infra.dev.clinicamind.com
mkdir -p ~/llamastack && cd ~/llamastack
```

#### 2. Create Configuration
```yaml
# ~/llamastack/run.yaml
version: '2'
image_name: llamastack-local
apis:
  - inference
  - telemetry

providers:
  inference:
    - provider_id: groq
      provider_type: remote::groq
      config:
        api_key: ${env.GROQ_API_KEY}

  telemetry:
    - provider_id: meta-reference
      provider_type: inline::meta-reference
      config:
        service_name: llamastack
        sinks: [otel_trace, otel_metric]
        otel_exporter:
          otlp_endpoint: https://langfuse.convo-infra.dev.clinicamind.com/api/public/otel

models:
  - metadata: {}
    model_id: llama-3.3-70b-versatile
    provider_id: groq
    provider_model_id: llama-3.3-70b-versatile
```

#### 3. Create docker-compose.yml
```yaml
# ~/llamastack/docker-compose.yml
services:
  llamastack:
    image: llamastack/distribution-remote-vllm:latest
    container_name: llamastack
    restart: always
    ports:
      - "8321:8321"
    volumes:
      - ./run.yaml:/root/run.yaml:ro
    environment:
      - GROQ_API_KEY=${GROQ_API_KEY}
    command: ["--yaml-config", "/root/run.yaml", "--port", "8321"]
    extra_hosts:
      - "host.docker.internal:host-gateway"
```

#### 4. Create .env
```bash
cat > .env << EOF
GROQ_API_KEY=your_groq_api_key_here
EOF
```

#### 5. Start LlamaStack
```bash
cd ~/llamastack
docker compose up -d
docker compose logs -f llamastack
```

#### 6. Test Endpoint
```bash
# List models
curl http://localhost:8321/v1/models

# Test inference
curl http://localhost:8321/v1/inference/chat-completion \
  -H "Content-Type: application/json" \
  -d '{
    "model_id": "llama-3.3-70b-versatile",
    "messages": [{"role": "user", "content": "Hello"}]
  }'
```

### Validation Checklist
- [ ] LlamaStack server running on port 8321
- [ ] `curl http://localhost:8321/v1/models` returns model list
- [ ] Test inference returns response
- [ ] Traces appear in Langfuse (via OTLP)

---

## Branch: feat/mastra

### Scope
Implement Mastra agent with LlamaStack provider and integrate with LiveKit.

### Files to Create/Modify

| File | Action | Description |
|------|--------|-------------|
| `package.json` | MODIFY | Add @mastra/core, @mastra/langfuse, llama-stack-client |
| `.env.example` | MODIFY | Add new environment variables |
| `src/agent/mastra/index.ts` | CREATE | Mastra initialization |
| `src/agent/mastra/llamastack-provider.ts` | CREATE | LlamaStack inference wrapper |
| `src/agent/mastra/luna-agent.ts` | CREATE | Agent definition |
| `src/agent/mastra/tools/appointment.ts` | CREATE | Appointment tools |
| `src/agent/mastra/tools/call-control.ts` | CREATE | Call control tools |
| `workers/livekit-agent.ts` | MODIFY | Use Mastra agent |

### Tasks

#### 1. Install Dependencies
```bash
pnpm add @mastra/core @mastra/langfuse llama-stack-client zod
```

#### 2. Create Mastra Initialization
```typescript
// src/agent/mastra/index.ts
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
          }),
        ],
      },
    },
  },
});
```

#### 3. Create LlamaStack Provider
```typescript
// src/agent/mastra/llamastack-provider.ts
import LlamaStackClient from "llama-stack-client";

const llamastack = new LlamaStackClient({
  baseURL: process.env.LLAMASTACK_URL || "http://localhost:8321",
});

export async function* generateWithLlamaStack(
  messages: Array<{ role: string; content: string }>,
  tools?: Array<any>
) {
  const response = await llamastack.inference.chatCompletion({
    model_id: process.env.INFERENCE_MODEL || "llama-3.3-70b-versatile",
    messages,
    tools,
    stream: true,
  });

  for await (const chunk of response) {
    yield chunk;
  }
}
```

#### 4. Create Luna Agent
```typescript
// src/agent/mastra/luna-agent.ts
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { mastra } from "./index";
import { generateWithLlamaStack } from "./llamastack-provider";

const confirmAppointment = createTool({
  name: "confirm_appointment",
  description: "Confirm the patient's appointment",
  parameters: z.object({
    confirmed: z.boolean(),
    notes: z.string().optional(),
  }),
  execute: async ({ confirmed, notes }) => {
    // Call backend API
    return { success: true, confirmed };
  },
});

const endCall = createTool({
  name: "end_call",
  description: "End the call politely",
  parameters: z.object({
    reason: z.enum(["confirmed", "voicemail", "wrong_number", "callback_requested"]),
  }),
  execute: async ({ reason }) => {
    return { endCall: true, reason };
  },
});

export const lunaAgent = mastra.agent({
  name: "luna",
  model: {
    provider: "CUSTOM",
    generate: generateWithLlamaStack,
  },
  instructions: `You are Luna, a friendly medical office assistant...`,
  tools: [confirmAppointment, endCall],
});
```

#### 5. Integrate with LiveKit
```typescript
// workers/livekit-agent.ts (modified section)
import { lunaAgent } from "../src/agent/mastra/luna-agent";

const USE_NEW_STACK = process.env.ORCHESTRATION_ENGINE === "mastra-llamastack";

assistant.on("agentTranscriptReceived", async (msg) => {
  if (msg.role === "user") {
    if (USE_NEW_STACK) {
      const response = await lunaAgent.generate({
        input: msg.content,
        context: {
          phase: stateMachine.getPhase(),
          patient: stateMachine.getContext().patient,
          appointment: stateMachine.getContext().appointment,
        },
      });

      for await (const chunk of response.textStream) {
        assistant.say(chunk, { allowInterruptions: true });
      }

      for (const toolCall of await response.toolCalls) {
        if (toolCall.name === "end_call") {
          await handleEndCall(toolCall.result);
        }
      }
    } else {
      await legacyGenerateResponse(msg.content);
    }
  }
});
```

### Environment Variables
```env
# LlamaStack
LLAMASTACK_URL=http://localhost:8321
INFERENCE_MODEL=llama-3.3-70b-versatile

# Langfuse
LANGFUSE_PUBLIC_KEY=pk-lf-voice-agent
LANGFUSE_SECRET_KEY=sk-lf-...
LANGFUSE_BASE_URL=https://langfuse.convo-infra.dev.clinicamind.com

# Feature flags
ORCHESTRATION_ENGINE=mastra-llamastack  # or 'legacy'
TRACING_PROVIDER=langfuse               # 'langfuse', 'weave', or 'both'
```

### Validation Checklist
- [ ] Mastra initializes without errors
- [ ] Luna agent generates responses (isolated test)
- [ ] Tool calls work correctly
- [ ] Traces appear in Langfuse (Mastra + LlamaStack)
- [ ] Test call with `ORCHESTRATION_ENGINE=mastra-llamastack`
- [ ] Latency is acceptable

---

## Cleanup Phase (After All Branches Merged)

### Remove Legacy Code
```bash
pnpm remove weave
```

### Delete Files
- `src/observability/weave.ts`
- `src/agent/orchestration/groq-adapter.ts`
- `src/agent/orchestration/mastra-adapter.ts` (old custom one)
- `src/agent/orchestration/llm-adapter.factory.ts`
- `src/agent/orchestration/llm-adapter.interface.ts`

### Remove Environment Variables
- `WANDB_API_KEY`
- `WANDB_PROJECT`

---

## EC2 Resource Requirements

| Service | CPU | RAM |
|---------|-----|-----|
| Existing (LiveKit, Mongo, Redis, MinIO) | 2 cores | 4GB |
| LlamaStack Server | 0.5 core | 1GB |
| Langfuse Stack | 4 cores | 10GB |
| **Total** | **6.5 cores** | **15GB** |

**Recommendation:** Upgrade EC2 to t3.xlarge (4 vCPU, 16GB) or t3.2xlarge (8 vCPU, 32GB)

---

## Success Criteria

1. **Layered architecture works**: LiveKit → Mastra → LlamaStack → Langfuse
2. **Provider flexibility**: Can switch Groq → Ollama via LlamaStack config
3. **Dual tracing**: Both Mastra and LlamaStack traces in Langfuse
4. **Tool calling**: Appointments confirmed/rescheduled via Mastra tools
5. **Zero Weave code** remains
6. **Latency unchanged** or improved

---

## References

- [Mastra Documentation](https://mastra.ai/docs)
- [Mastra Langfuse Integration](https://mastra.ai/reference/observability/tracing/exporters/langfuse)
- [LlamaStack Documentation](https://llamastack.github.io/docs)
- [LlamaStack TypeScript SDK](https://github.com/meta-llama/llama-stack-client-typescript)
- [Langfuse OpenTelemetry](https://langfuse.com/integrations/native/opentelemetry)
- [Node.js LlamaStack Guide](https://developers.redhat.com/articles/2025/04/02/practical-guide-llama-stack-nodejs-developers)

# Langfuse Self-Hosted Deployment

This directory contains the configuration files for deploying Langfuse v3 on EC2.

## Overview

Langfuse provides LLM observability including:
- Trace visualization for agent conversations
- Token usage and cost tracking
- Latency metrics (TTFB, generation time)
- Prompt versioning and A/B testing
- OpenTelemetry (OTLP) ingestion endpoint

## Quick Start

### 1. Generate Secrets

```bash
./scripts/deploy-langfuse.sh generate-secrets
```

Copy the output to `infra/langfuse/.env`.

### 2. Create .env File

```bash
cp infra/langfuse/.env.example infra/langfuse/.env
# Edit .env with your generated secrets
```

### 3. Deploy to EC2

```bash
# Initial setup (sync files, configure nginx)
./scripts/deploy-langfuse.sh setup

# Add DNS record for langfuse.convo-infra.dev.clinicamind.com

# Start services
./scripts/deploy-langfuse.sh start
```

### 4. Access Langfuse

- URL: https://langfuse.convo-infra.dev.clinicamind.com
- Default credentials: From `LANGFUSE_INIT_USER_EMAIL` and `LANGFUSE_INIT_USER_PASSWORD` in .env

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Langfuse Stack                            │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐  │
│  │ langfuse-web │    │   worker     │    │  clickhouse  │  │
│  │   (Next.js)  │    │  (async jobs)│    │  (analytics) │  │
│  │   :3100      │    │              │    │              │  │
│  └──────────────┘    └──────────────┘    └──────────────┘  │
│         │                   │                   │           │
│         └───────────────────┴───────────────────┘           │
│                             │                               │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐  │
│  │   postgres   │    │    redis     │    │    minio     │  │
│  │   (metadata) │    │   (queues)   │    │   (blobs)    │  │
│  └──────────────┘    └──────────────┘    └──────────────┘  │
│                                                 ▲           │
│                                                 │           │
│                                    (uses existing MinIO)    │
└─────────────────────────────────────────────────────────────┘
```

## Files

| File | Purpose |
|------|---------|
| `docker-compose.yml` | Container orchestration |
| `.env.example` | Environment template |
| `nginx.conf` | Reverse proxy configuration |

## Management Commands

```bash
# View status
./scripts/deploy-langfuse.sh status

# View logs
./scripts/deploy-langfuse.sh logs
./scripts/deploy-langfuse.sh logs langfuse-web

# Restart services
./scripts/deploy-langfuse.sh restart

# Update images
./scripts/deploy-langfuse.sh pull
./scripts/deploy-langfuse.sh restart

# Stop services
./scripts/deploy-langfuse.sh stop

# Remove completely (WARNING: deletes data)
./scripts/deploy-langfuse.sh destroy
```

## Integration

### Agent Configuration

Add to your `.env`:

```env
LANGFUSE_ENABLED=true
LANGFUSE_PUBLIC_KEY=pk-lf-voice-agent
LANGFUSE_SECRET_KEY=sk-lf-...
LANGFUSE_BASE_URL=https://langfuse.convo-infra.dev.clinicamind.com
```

### OTLP Endpoint

For OpenTelemetry sources (like LlamaStack):

```
https://langfuse.convo-infra.dev.clinicamind.com/api/public/otel
```

## Resource Requirements

| Service | CPU | RAM | Storage |
|---------|-----|-----|---------|
| langfuse-web | 1 core | 2GB | - |
| langfuse-worker | 1 core | 2GB | - |
| clickhouse | 1 core | 4GB | 50GB+ |
| postgres | 0.5 core | 1GB | 10GB |
| redis | 0.5 core | 512MB | - |
| **Total** | **4 cores** | **10GB** | **60GB** |

## Troubleshooting

### Services not starting

Check logs:
```bash
./scripts/deploy-langfuse.sh logs
```

### Can't access UI

1. Verify nginx is configured: `sudo nginx -t`
2. Check DNS resolves to EC2 IP
3. Verify SSL certificate exists
4. Check port 3100 is listening: `netstat -tlnp | grep 3100`

### ClickHouse health check failing

ClickHouse needs time to initialize. Wait 30-60 seconds after first start.

### MinIO connection errors

Ensure the existing MinIO container is running and the `langfuse` bucket exists:
```bash
docker exec minio mc mb local/langfuse --ignore-existing
```

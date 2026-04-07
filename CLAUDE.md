# Claude Code Rules for conversational-infra

## Git Commits

- **Do NOT include `Co-Authored-By` lines in commit messages**

## CRITICAL: Deployment Rules

**NEVER deploy, restart services, or make changes to production infrastructure (EC2, servers, etc.) without FIRST reading the deployment documentation in `docs/deployment.md` and `docs/aws-deployment-guide.md`.**

This is a production system with live voice agents handling real calls. Unauthorized or improvised deployments can:
- Shut down production agents
- Interrupt active customer calls
- Cause service outages

### Before ANY deployment action:
1. Read `docs/deployment.md`
2. Read `docs/aws-deployment-guide.md`
3. Ask the user how they want to deploy if unclear
4. NEVER assume or improvise deployment procedures

### Forbidden without explicit user confirmation:
- `rm -rf` on EC2 directories
- Restarting PM2 processes
- Running deploy scripts without reading them first
- Making changes to production .env files
- Any SSH commands that modify production state

## Infrastructure Map

**ALWAYS review `docs/INFRASTRUCTURE.md` for the full reference.**

### AWS Organization
- **Clinica Mind** (203918854010) - Management account
- **Development** (272618257740) - Development environment (us-east-1)

### Quick Reference

| Instance | Public IP | SSH |
|----------|-----------|-----|
| conversational-dev | 54.198.5.168 | `ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168` |
| langfuse-dev | 100.48.189.218 | `ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218` |

### URLs
- Langfuse: https://langfuse.convo-infra.dev.clinicamind.com
- Voice Dashboard: https://main.dn2i69n9xainb.amplifyapp.com

## Infrastructure Rules

### Disk Space Management
- **ALWAYS check disk space (`df -h`) before any deployment or Docker operations**
- Langfuse EC2 has limited disk - monitor with `df -h` before pulling images
- If disk is >80% full, clean up logs before proceeding:
  ```bash
  # On langfuse-dev
  sudo truncate -s 0 /var/lib/docker/volumes/langfuse_langfuse_clickhouse_logs/_data/*.log
  docker system prune -f
  ```
- Consider moving logs to S3/MinIO instead of local disk

### Before ANY infrastructure change:
1. Identify which EC2 instance you're working with
2. Check disk space: `df -h`
3. Check running services: `pm2 list` or `docker ps`
4. Read relevant deployment docs

## Deployment Notes

- EC2 does NOT use git - code is deployed via rsync via `scripts/deploy-agent-to-ec2.sh`
- The `.env` file on EC2 is **regenerated from local environment variables** during each deployment - do not manually edit the EC2 `.env` file as it will be overwritten
- The agent runs under PM2 as `livekit-agent`
- **Langfuse environment variables** must be set locally for the deploy script to include them

## CRITICAL: Internal vs Public URLs

**READ `docs/internal-vs-public-urls.md` BEFORE making ANY changes to URLs or environment variables.**

### The Golden Rule

> **All services on EC2 communicate via localhost. All URLs returned to browser clients MUST use the nginx domain (`convo-infra.dev.clinicamind.com`).**

### NEVER DO THIS:

```typescript
// WRONG - browser can't reach EC2's localhost
return { serverUrl: 'ws://localhost:7880' };

// WRONG - exposes direct IP, bypasses SSL
return { audioUrl: 'http://54.198.5.168:4000/audio/...' };

// WRONG - returning internal URL to browser clients
return { serverUrl: config.livekit.url };
```

### ALWAYS DO THIS:

```typescript
// CORRECT - use public URL for browser clients
return { serverUrl: config.livekit.publicUrl };  // wss://convo-infra.dev.clinicamind.com/livekit/

// CORRECT - use nginx domain for browser-facing URLs
return { audioUrl: `${config.publicUrl}/audio/${roomName}` };  // https://convo-infra.dev.clinicamind.com/audio/...
```

### Environment Variable Pattern

| Variable | Purpose | Example Value |
|----------|---------|---------------|
| `LIVEKIT_URL` | Server-side operations (internal) | `ws://localhost:7880` |
| `LIVEKIT_PUBLIC_URL` | Returned to browser clients | `wss://convo-infra.dev.clinicamind.com/livekit/` |
| `PUBLIC_URL` | Audio/API URLs for browser | `https://convo-infra.dev.clinicamind.com` |

### Why This Matters

The Amplify frontend is EXTERNAL - it cannot access:
- `localhost` (that's the user's machine, not EC2)
- `54.198.5.168:4000` directly (bypasses SSL, exposes ports)

All external traffic MUST go through nginx which handles:
- TLS termination (HTTPS/WSS)
- Proxying to localhost services
- Security (no direct port exposure)

## CRITICAL: Self-Hosted Services

**We run our OWN instances of services. NEVER use cloud/SaaS URLs.**

### Self-Hosted Service URLs

| Service | Self-Hosted URL | Project ID | NEVER Use |
|---------|-----------------|------------|-----------|
| Langfuse | `https://langfuse.convo-infra.dev.clinicamind.com` | `voice-agent-project` | `cloud.langfuse.com`, `default` |

### NEVER DO THIS:

```typescript
// WRONG - we don't use Langfuse Cloud
baseUrl: 'https://cloud.langfuse.com'

// WRONG - hardcoding cloud URLs
const langfuseUrl = 'https://cloud.langfuse.com/project/...';
```

### ALWAYS DO THIS:

```typescript
// CORRECT - use our self-hosted Langfuse
baseUrl: process.env.LANGFUSE_BASE_URL || 'https://langfuse.convo-infra.dev.clinicamind.com'
```

### Why Self-Hosted?

1. **Data privacy** - Call data stays on our infrastructure
2. **Cost control** - No per-trace SaaS fees
3. **Customization** - Full control over retention, access
4. **Compliance** - Healthcare data doesn't leave our systems

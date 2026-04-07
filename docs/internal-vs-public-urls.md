# Internal vs Public URLs

This document explains the critical distinction between internal (localhost) and public (nginx domain) URLs in the conversational-infra architecture.

## The Golden Rule

> **All services on EC2 communicate via localhost. All URLs returned to browser clients use the nginx domain.**

## Why This Matters

The voice dashboard frontend is hosted on AWS Amplify (external). When the browser receives a URL like `ws://localhost:7880`, it tries to connect to **its own machine**, not the EC2 server. This breaks features like Listen In and audio playback.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Browser (Amplify Frontend)                                               │
│ https://main.dn2i69n9xainb.amplifyapp.com                               │
│                                                                          │
│ Can access: convo-infra.dev.clinicamind.com (public domain)             │
│ CANNOT access: localhost, 54.198.5.168 ports directly                   │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                              HTTPS / WSS
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ nginx (TLS termination) - convo-infra.dev.clinicamind.com:443          │
│                                                                          │
│   /graphql, /audio/*  ──────►  http://127.0.0.1:4000                    │
│   /livekit/*          ──────►  ws://127.0.0.1:7880                      │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                               localhost
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ EC2 Instance (54.198.5.168)                                              │
│                                                                          │
│   voice-dashboard server :4000  (GraphQL API, audio proxy)              │
│   LiveKit server         :7880  (WebSocket signaling)                   │
│   MongoDB                :27017 (call history)                          │
│   Redis                  :6379  (call state)                            │
│   MinIO                  :9000  (recordings)                            │
└─────────────────────────────────────────────────────────────────────────┘
```

## URL Reference Table

| Service | Internal URL (server-to-server) | Public URL (browser clients) |
|---------|--------------------------------|------------------------------|
| GraphQL | `http://localhost:4000/graphql` | `https://convo-infra.dev.clinicamind.com/graphql` |
| Audio | `http://localhost:4000/audio/*` | `https://convo-infra.dev.clinicamind.com/audio/*` |
| LiveKit | `ws://localhost:7880` | `wss://convo-infra.dev.clinicamind.com/livekit/` |
| MongoDB | `mongodb://localhost:27017` | N/A (never exposed) |
| Redis | `redis://localhost:6379` | N/A (never exposed) |
| MinIO | `http://localhost:9000` | N/A (never exposed) |

## Environment Variables

### voice-dashboard server (.env.production)

```env
# INTERNAL - for server-side operations (connecting to local services)
LIVEKIT_URL=ws://localhost:7880
MONGODB_URL=mongodb://localhost:27017/clinicamind
REDIS_URL=redis://localhost:6379
S3_ENDPOINT=http://localhost:9000

# PUBLIC - returned to browser clients via GraphQL responses
LIVEKIT_PUBLIC_URL=wss://convo-infra.dev.clinicamind.com/livekit/
PUBLIC_URL=https://convo-infra.dev.clinicamind.com
```

### Key Distinction

- `LIVEKIT_URL` - Used by the server to call LiveKit APIs (listRooms, etc.)
- `LIVEKIT_PUBLIC_URL` - Returned to browser in `getListenToken` response

## Code Pattern

### Correct Implementation

```typescript
// config.ts
livekit: {
  url: process.env.LIVEKIT_URL || 'ws://localhost:7880',           // Internal
  publicUrl: process.env.LIVEKIT_PUBLIC_URL || process.env.LIVEKIT_URL,  // Public
}

// livekit.service.ts
generateListenToken() {
  return {
    token: jwt,
    serverUrl: this.publicUrl,  // Return PUBLIC URL to browser
  };
}
```

### What NOT to Do

```typescript
// WRONG - returns localhost to browser
return { serverUrl: 'ws://localhost:7880' };

// WRONG - exposes direct IP, bypasses SSL
return { serverUrl: 'ws://54.198.5.168:7880' };

// WRONG - uses internal URL for browser clients
return { serverUrl: config.livekit.url };
```

## nginx Configuration

The nginx proxy at `/etc/nginx/conf.d/convo-infra.conf` handles the routing:

```nginx
# LiveKit WebSocket (strips /livekit/ prefix)
location /livekit/ {
    proxy_pass http://127.0.0.1:7880/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    # ... other headers
}

# Everything else goes to voice-dashboard server
location / {
    proxy_pass http://127.0.0.1:4000;
    # ... headers
}
```

Source file: `infra/voice-dashboard/nginx.conf`

## Troubleshooting

### "Listen In" not connecting

**Symptom**: Browser shows "CONNECTING..." forever or fails immediately

**Check**: What URL is the browser trying to connect to?
- If `ws://localhost:7880` - Server is returning internal URL (bug)
- If `wss://convo-infra.dev.clinicamind.com/livekit/` - Correct, check nginx

**Fix**: Ensure `LIVEKIT_PUBLIC_URL` is set in .env.production and server is using `config.livekit.publicUrl` for browser responses.

### Audio not loading

**Symptom**: "Failed to load audio" error

**Check**: What URL is the browser requesting?
- If `http://54.198.5.168:4000/audio/...` - Using direct IP (bug)
- If `https://convo-infra.dev.clinicamind.com/audio/...` - Correct, check nginx

**Fix**: Ensure `PUBLIC_URL=https://convo-infra.dev.clinicamind.com` in .env.production

### nginx not proxying LiveKit

**Symptom**: 404 or connection refused on `/livekit/` paths

**Check**:
```bash
# On EC2
sudo nginx -t
cat /etc/nginx/conf.d/convo-infra.conf | grep -A5 "location /livekit"
```

**Fix**: Deploy the nginx config from `infra/voice-dashboard/nginx.conf`

## Related Documentation

- [SSL/TLS Certificates](./ssl-certificates.md) - Full nginx configuration
- [AWS Deployment Guide](./aws-deployment-guide.md) - Deployment procedures
- [Infrastructure Reference](./INFRASTRUCTURE.md) - Service inventory

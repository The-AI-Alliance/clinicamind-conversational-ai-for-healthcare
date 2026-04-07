# SSL/TLS Certificate Setup

This guide documents the SSL certificate configuration for the conversational-infra services using Let's Encrypt.

## Overview

The EC2 instance uses nginx as a reverse proxy with TLS termination, forwarding decrypted traffic to internal services.

```
┌──────────────┐     HTTPS     ┌──────────────┐     HTTP      ┌──────────────┐
│   Browser    │──────────────▶│    nginx     │──────────────▶│   Backend    │
│              │    :443       │  (TLS term)  │   :4000       │   Services   │
└──────────────┘               └──────────────┘               └──────────────┘
```

## Current Configuration

| Domain | Certificate | Expires | Auto-Renew |
|--------|-------------|---------|------------|
| convo-infra.dev.clinicamind.com | Let's Encrypt | 90 days | Yes (certbot timer) |

### Certificate Locations

```
/etc/letsencrypt/live/convo-infra.dev.clinicamind.com/
├── fullchain.pem   # Certificate + intermediate chain
├── privkey.pem     # Private key
├── cert.pem        # Certificate only
└── chain.pem       # Intermediate chain only
```

## Nginx Configuration

The SSL configuration is at `/etc/nginx/conf.d/convo-infra.conf`.

**Source file**: `infra/voice-dashboard/nginx.conf`

### Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Browser (Amplify Frontend)                                               │
│ https://main.dn2i69n9xainb.amplifyapp.com                               │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
         ┌──────────────────────────┴──────────────────────────┐
         │ HTTPS/WSS                                           │
         ▼                                                     ▼
┌─────────────────────────────┐               ┌─────────────────────────────┐
│ GraphQL + Audio             │               │ LiveKit WebSocket           │
│ /graphql, /audio/*          │               │ /livekit/*                  │
│ https://convo-infra...      │               │ wss://convo-infra.../livekit/│
└─────────────────────────────┘               └─────────────────────────────┘
         │                                                     │
         │ nginx (TLS termination)                            │
         ▼                                                     ▼
┌─────────────────────────────┐               ┌─────────────────────────────┐
│ voice-dashboard server      │               │ LiveKit Server              │
│ http://127.0.0.1:4000       │               │ ws://127.0.0.1:7880         │
└─────────────────────────────┘               └─────────────────────────────┘
```

**Key principle**: External traffic goes through nginx with SSL. Internal services communicate via localhost.

### Why This Matters

The Amplify frontend is hosted externally and cannot access `localhost` on the EC2 instance. All URLs returned to the browser must use the public domain (`convo-infra.dev.clinicamind.com`) which nginx proxies to localhost services.

| Service | Internal URL (server-side) | Public URL (browser clients) |
|---------|---------------------------|------------------------------|
| GraphQL | `http://localhost:4000/graphql` | `https://convo-infra.dev.clinicamind.com/graphql` |
| Audio | `http://localhost:4000/audio/*` | `https://convo-infra.dev.clinicamind.com/audio/*` |
| LiveKit | `ws://localhost:7880` | `wss://convo-infra.dev.clinicamind.com/livekit/` |

### Full Configuration

```nginx
# HTTPS server
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name convo-infra.dev.clinicamind.com;

    ssl_certificate /etc/letsencrypt/live/convo-infra.dev.clinicamind.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/convo-infra.dev.clinicamind.com/privkey.pem;

    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 10m;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384;
    ssl_prefer_server_ciphers off;

    # LiveKit WebSocket proxy (for Listen In feature)
    # Strips /livekit/ prefix and forwards to LiveKit server
    location /livekit/ {
        proxy_pass http://127.0.0.1:7880/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 60s;
        proxy_send_timeout 300s;
        proxy_read_timeout 300s;
        proxy_buffering off;
    }

    # Voice Dashboard API (GraphQL + Audio proxy)
    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache_bypass $http_upgrade;
    }
}

# HTTP to HTTPS redirect
server {
    listen 80;
    listen [::]:80;
    server_name convo-infra.dev.clinicamind.com;

    # Allow ACME challenges for auto-renewal
    location /.well-known/acme-challenge/ {
        root /usr/share/nginx/html;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}
```

### Deploy Updated Nginx Config

```bash
# From local machine
scp -i ~/.ssh/conversational-dev-key.pem \
  infra/voice-dashboard/nginx.conf \
  ec2-user@54.198.5.168:/tmp/convo-infra.conf

# On EC2
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
sudo cp /tmp/convo-infra.conf /etc/nginx/conf.d/convo-infra.conf
sudo nginx -t && sudo systemctl reload nginx
```

## Issuing a New Certificate

### Prerequisites

1. **DNS**: Domain must resolve to EC2 public IP
2. **Port 80**: Must be accessible from the internet (for HTTP-01 challenge)

### Network Requirements (Three Layers)

Traffic must pass through ALL three layers:

| Layer | Configuration |
|-------|--------------|
| **Security Group** | Inbound: TCP 80 from 0.0.0.0/0 |
| **Network ACL** | Inbound: TCP 80 Allow, Outbound: TCP 1024-65535 Allow (ephemeral ports) |
| **firewalld** | `firewall-cmd --add-port=80/tcp` |

### Issue Certificate

```bash
# Install certbot (if not installed)
sudo dnf install -y certbot python3-certbot-nginx

# Issue certificate (nginx must be running)
sudo certbot certonly --nginx \
  -d convo-infra.dev.clinicamind.com \
  --non-interactive \
  --agree-tos \
  --email your-email@example.com
```

### Verify Certificate

```bash
# Check certificate details
echo | openssl s_client -connect convo-infra.dev.clinicamind.com:443 -servername convo-infra.dev.clinicamind.com 2>/dev/null | openssl x509 -noout -subject -issuer -dates

# Test HTTPS
curl -I https://convo-infra.dev.clinicamind.com
```

## Certificate Renewal

Certbot installs a systemd timer for automatic renewal:

```bash
# Check renewal timer
sudo systemctl status certbot-renew.timer

# Test renewal (dry run)
sudo certbot renew --dry-run

# Force renewal (if needed)
sudo certbot renew --force-renewal
```

The timer runs twice daily and renews certificates within 30 days of expiry.

## Troubleshooting

### "Connection refused" on port 80

Check all three network layers:

```bash
# 1. Check firewalld
sudo firewall-cmd --list-ports
# Should include 80/tcp

# 2. Check nginx is listening
sudo ss -tlnp | grep ':80'
# Should show nginx

# 3. Test locally
curl -I http://localhost:80
# Should return 200 or 301

# 4. Test from outside
nc -zv <EC2_IP> 80
# Should succeed
```

**Root Cause Analysis:** If local works but external fails:
- Security Group: Check inbound rules in AWS Console
- Network ACL: Check both inbound AND outbound rules (NACLs are stateless!)
- firewalld: Most common blocker on Amazon Linux 2023

### Adding port 80 to firewalld

```bash
# Add to both zones (public and docker)
sudo firewall-cmd --add-port=80/tcp
sudo firewall-cmd --add-port=80/tcp --permanent
sudo firewall-cmd --zone=docker --add-port=80/tcp
sudo firewall-cmd --zone=docker --add-port=80/tcp --permanent
```

### Certificate verification failed

If Let's Encrypt can't verify your domain:

1. **DNS propagation**: Wait 5-10 minutes after DNS changes
   ```bash
   dig +short convo-infra.dev.clinicamind.com
   # Should return EC2 IP
   ```

2. **CNAME conflicts**: Check for wildcard CNAMEs intercepting ACME challenges
   ```bash
   dig _acme-challenge.convo-infra.dev.clinicamind.com CNAME
   # Should return NXDOMAIN, not a CNAME
   ```

3. **HTTP accessible**: Verify from Let's Encrypt's perspective
   ```bash
   curl -I http://convo-infra.dev.clinicamind.com/.well-known/acme-challenge/test
   # Should return 404 (file not found), not connection error
   ```

### DNS Challenge Alternative

If HTTP challenge isn't possible, use DNS challenge:

```bash
# This requires manual TXT record creation
sudo certbot certonly --manual --preferred-challenges dns \
  -d convo-infra.dev.clinicamind.com
```

You'll be prompted to create a TXT record at `_acme-challenge.convo-infra.dev.clinicamind.com`.

## Security Considerations

### Port 80 Access

Port 80 remains open for:
1. HTTP to HTTPS redirect (user experience)
2. ACME challenge for certificate renewal

If you want to close port 80 after initial certificate issuance:
- Certbot can still renew using the existing webroot
- But if nginx restarts during renewal, it may fail
- Recommendation: Keep port 80 open

### Certificate Security

- Private key permissions: `chmod 600 /etc/letsencrypt/live/*/privkey.pem`
- Only root should access `/etc/letsencrypt/live/`
- Never commit certificates to git

### TLS Configuration

Current config uses modern TLS settings:
- TLS 1.2 and 1.3 only (no SSLv3, TLS 1.0, TLS 1.1)
- Strong cipher suites (ECDHE + AES-GCM)
- HTTP/2 enabled

Test your configuration:
```bash
# SSL Labs test (online)
# https://www.ssllabs.com/ssltest/analyze.html?d=convo-infra.dev.clinicamind.com

# Local test
nmap --script ssl-enum-ciphers -p 443 convo-infra.dev.clinicamind.com
```

## Adding New Domains

To add SSL for additional subdomains:

```bash
# Issue certificate for new domain
sudo certbot certonly --nginx -d new-domain.dev.clinicamind.com

# Create nginx config
sudo vim /etc/nginx/conf.d/new-domain.conf

# Test and reload
sudo nginx -t && sudo systemctl reload nginx
```

## Monitoring

### Certificate Expiry

Set up monitoring for certificate expiry:

```bash
# Check days until expiry
sudo certbot certificates

# Script to check expiry (for cron/monitoring)
openssl x509 -enddate -noout -in /etc/letsencrypt/live/convo-infra.dev.clinicamind.com/cert.pem
```

### Renewal Logs

```bash
# Check renewal logs
sudo journalctl -u certbot-renew

# Check certbot logs
sudo cat /var/log/letsencrypt/letsencrypt.log
```

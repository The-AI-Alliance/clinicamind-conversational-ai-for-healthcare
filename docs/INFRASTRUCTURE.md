# Infrastructure Reference

## AWS Organization

| Account | Account ID | Purpose |
|---------|------------|---------|
| Clinica Mind | 203918854010 | Management (root) account |
| Development | 272618257740 | Development environment |

---

## Development Account (272618257740)

### EC2 Instances

| Name | Instance ID | Public IP | Private IP | Purpose | SSH |
|------|-------------|-----------|------------|---------|-----|
| conversational-dev | (check console) | 54.198.5.168 | - | Voice agent, LiveKit, Redis, MongoDB, MinIO | `ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168` |
| langfuse-dev | i-0bd475cf2998c41ab | 100.48.189.218 | 172.31.27.147 | Langfuse observability | `ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218` |

### DNS (Route 53 - dev.clinicamind.com)

| Record | Type | Value | Purpose |
|--------|------|-------|---------|
| convo-infra.dev.clinicamind.com | A | 54.198.5.168 | Voice agent API |
| langfuse.convo-infra.dev.clinicamind.com | A | 100.48.189.218 | Langfuse dashboard |

### URLs

| Service | URL |
|---------|-----|
| Langfuse Dashboard | https://langfuse.convo-infra.dev.clinicamind.com |
| Voice Dashboard | https://main.dn2i69n9xainb.amplifyapp.com |

---

## Services by Instance

### conversational-dev (54.198.5.168)

| Service | Type | Port | Notes |
|---------|------|------|-------|
| livekit-agent | PM2 | - | Voice agent worker |
| dashboard-server | PM2 | 4000 | GraphQL API |
| LiveKit Server | Native | 7880 | WebSocket |
| Redis | Native | 6379 | Call state |
| MongoDB | Native | 27017 | Call history |
| MinIO | Native | 9000 | Recordings |

**Commands:**
```bash
# SSH
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168

# View agent logs
pm2 logs livekit-agent

# Restart agent
cd /home/ec2-user/conversational-infra && pm2 restart livekit-agent

# Check all services
pm2 list
```

### langfuse-dev (100.48.189.218)

| Service | Type | Notes |
|---------|------|-------|
| langfuse-langfuse-web-1 | Docker | Web UI |
| langfuse-langfuse-worker-1 | Docker | Background worker |
| langfuse-langfuse-postgres-1 | Docker | Database |
| langfuse-langfuse-redis-1 | Docker | Cache |
| langfuse-clickhouse-1 | Docker | Analytics |
| langfuse-minio-1 | Docker | Blob storage |
| langfuse-nginx-1 | Docker | Reverse proxy |

**Commands:**
```bash
# SSH
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218

# View Langfuse logs
sudo docker logs langfuse-langfuse-web-1 --tail 100

# Restart Langfuse
cd ~/langfuse && sudo docker compose restart

# Check disk space (important!)
df -h

# Check all containers
sudo docker ps
```

---

## SSH Keys

All instances use: `~/.ssh/conversational-dev-key.pem`

---

## Langfuse Configuration

```env
LANGFUSE_PUBLIC_KEY=pk-lf-voice-agent
LANGFUSE_SECRET_KEY=sk-lf-592fa33ca210a77119d1fedf77971485c88be7595d3998d60097f12d0f321dc2
LANGFUSE_BASE_URL=https://langfuse.convo-infra.dev.clinicamind.com
LANGFUSE_PROJECT_ID=voice-agent-project
```

---

## Quick Troubleshooting

### Agent not receiving calls
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
pm2 logs livekit-agent --lines 50
```

### Langfuse traces not appearing
```bash
# Check agent can reach Langfuse
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@54.198.5.168
curl -s https://langfuse.convo-infra.dev.clinicamind.com/api/public/health

# Check Langfuse server
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218
sudo docker ps
df -h  # Check disk space
```

### Langfuse disk full
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218
df -h
# If full, clean up Docker (removes old images):
sudo docker system prune -af
# Also truncate ClickHouse logs if needed:
sudo truncate -s 0 /var/lib/docker/volumes/langfuse_langfuse_clickhouse_logs/_data/*.log
```

**Note:** A systemd timer runs daily at 4am to automatically clean Docker images older than 7 days. Check status with:
```bash
sudo systemctl list-timers docker-cleanup.timer
```

### Why disk fills up
- **Docker images accumulate** when pulling new Langfuse versions
- **ClickHouse logs** can grow very large with trace data
- **Docker container logs** from Langfuse services
- Old images aren't automatically removed
- Solution: Automatic monitoring + cleanup (configured below)

---

## Disk Monitoring & Alerts

A monitoring script runs every 5 minutes on langfuse-dev and sends Slack alerts to #alerts-voice-infra when disk usage exceeds thresholds.

### Thresholds
| Level | Usage | Action |
|-------|-------|--------|
| Warning | 70% | Slack alert only |
| Critical | 85% | Slack alert only |
| Auto-cleanup | 90% | Automatic Docker cleanup + Slack alert |

### Deploy/Update Monitoring

```bash
# From your local machine
SSH_KEY=~/.ssh/conversational-dev-key.pem
LANGFUSE_IP=100.48.189.218

# Copy the monitoring script
scp -i $SSH_KEY scripts/langfuse-disk-monitor.sh ec2-user@$LANGFUSE_IP:~/

# SSH and set up systemd
ssh -i $SSH_KEY ec2-user@$LANGFUSE_IP << 'EOF'
chmod +x ~/langfuse-disk-monitor.sh

# Create systemd files
sudo tee /etc/systemd/system/langfuse-disk-monitor.service > /dev/null << 'SERVICE'
[Unit]
Description=Langfuse Disk Monitor
After=network.target

[Service]
Type=oneshot
ExecStart=/home/ec2-user/langfuse-disk-monitor.sh
User=ec2-user
Environment="SLACK_WEBHOOK_URL=<set-from-secret-store>"
SERVICE

sudo tee /etc/systemd/system/langfuse-disk-monitor.timer > /dev/null << 'TIMER'
[Unit]
Description=Run Langfuse disk monitor every 5 minutes

[Timer]
OnCalendar=*:0/5
Persistent=true

[Install]
WantedBy=timers.target
TIMER

# Enable and start
sudo systemctl daemon-reload
sudo systemctl enable langfuse-disk-monitor.timer
sudo systemctl start langfuse-disk-monitor.timer

# Verify
sudo systemctl list-timers langfuse-disk-monitor.timer
EOF
```

### Manual Test
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218 '~/langfuse-disk-monitor.sh'
```

### Check Timer Status
```bash
ssh -i ~/.ssh/conversational-dev-key.pem ec2-user@100.48.189.218 'sudo systemctl list-timers langfuse-disk-monitor.timer'
```

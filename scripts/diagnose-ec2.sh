#!/bin/bash
# EC2 Diagnostic Script - Run after reboot to investigate freeze
# Usage: ssh ec2-user@54.198.5.168 'bash -s' < scripts/diagnose-ec2.sh

echo "========================================="
echo "EC2 DIAGNOSTIC REPORT - $(date)"
echo "========================================="

echo ""
echo "=== 1. SYSTEM OVERVIEW ==="
uptime
echo ""
free -h
echo ""
df -h

echo ""
echo "=== 2. DMESG - OOM KILLER & ERRORS ==="
dmesg | grep -iE "oom|kill|error|fail|out of memory" | tail -30

echo ""
echo "=== 3. SYSTEM LOGS - RECENT ISSUES ==="
sudo journalctl -p err -n 50 --no-pager 2>/dev/null || sudo tail -50 /var/log/messages 2>/dev/null

echo ""
echo "=== 4. DOCKER STATUS ==="
docker ps -a --format "table {{.Names}}\t{{.Status}}\t{{.Size}}"
echo ""
docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}"

echo ""
echo "=== 5. DOCKER LOGS - RECENT ERRORS ==="
for container in livekit livekit-sip livekit-egress redis mongodb minio; do
  echo "--- $container ---"
  docker logs $container --tail 20 2>&1 | grep -iE "error|fail|oom|memory|crash" | tail -5
done

echo ""
echo "=== 6. PM2 STATUS ==="
pm2 list
echo ""
pm2 show livekit-agent 2>/dev/null | grep -E "restarts|uptime|memory|status"

echo ""
echo "=== 7. PM2 LOGS - ERRORS ==="
tail -50 ~/.pm2/logs/livekit-agent-error.log 2>/dev/null | grep -vE "not authenticated|404" | tail -20

echo ""
echo "=== 8. DISK USAGE - LARGE FILES ==="
du -sh ~/.pm2/logs/ 2>/dev/null
du -sh /var/lib/docker/ 2>/dev/null
ls -lah ~/.pm2/logs/*.log 2>/dev/null | head -10

echo ""
echo "=== 9. OPEN FILE DESCRIPTORS ==="
echo "System-wide: $(cat /proc/sys/fs/file-nr)"
lsof 2>/dev/null | wc -l

echo ""
echo "=== 10. TOP MEMORY CONSUMERS ==="
ps aux --sort=-%mem | head -10

echo ""
echo "=== 11. TOP CPU CONSUMERS ==="
ps aux --sort=-%cpu | head -10

echo ""
echo "=== 12. NETWORK CONNECTIONS ==="
ss -tuln | grep -E "LISTEN|ESTAB" | wc -l
echo "connections"
ss -s

echo ""
echo "========================================="
echo "DIAGNOSTIC COMPLETE"
echo "========================================="

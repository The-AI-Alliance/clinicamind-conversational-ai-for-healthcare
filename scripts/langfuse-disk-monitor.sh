#!/bin/bash
# Disk monitoring script for Langfuse server
# Sends Slack alerts when disk usage exceeds thresholds
# Deploy to: /home/ec2-user/langfuse-disk-monitor.sh

set -euo pipefail

# Configuration
SLACK_WEBHOOK_URL="${SLACK_WEBHOOK_URL:?SLACK_WEBHOOK_URL must be set}"
WARNING_THRESHOLD=70
CRITICAL_THRESHOLD=85
AUTO_CLEANUP_THRESHOLD=90
HOSTNAME=$(hostname)
INSTANCE="langfuse-dev (100.48.189.218)"

# Get disk usage percentage for root filesystem
get_disk_usage() {
  df / | tail -1 | awk '{print $5}' | tr -d '%'
}

# Get available disk space in human readable format
get_available_space() {
  df -h / | tail -1 | awk '{print $4}'
}

# Get total disk space
get_total_space() {
  df -h / | tail -1 | awk '{print $2}'
}

# Send Slack alert
send_slack_alert() {
  local severity="$1"
  local message="$2"
  local color="$3"
  local usage="$4"
  local available="$5"
  local total="$6"

  local payload=$(cat <<EOF
{
  "attachments": [
    {
      "color": "${color}",
      "title": "Disk Space Alert: ${severity}",
      "text": "${message}",
      "fields": [
        {"title": "Instance", "value": "${INSTANCE}", "short": true},
        {"title": "Usage", "value": "${usage}%", "short": true},
        {"title": "Available", "value": "${available}", "short": true},
        {"title": "Total", "value": "${total}", "short": true}
      ],
      "footer": "${HOSTNAME}",
      "ts": $(date +%s)
    }
  ]
}
EOF
)

  curl -s -X POST -H 'Content-type: application/json' \
    --data "${payload}" \
    "${SLACK_WEBHOOK_URL}" > /dev/null 2>&1 || true
}

# Run Docker cleanup
run_cleanup() {
  echo "[$(date)] Running automatic Docker cleanup..."

  # Remove unused images older than 24 hours
  sudo docker image prune -af --filter "until=24h" 2>/dev/null || true

  # Remove unused build cache
  sudo docker builder prune -af 2>/dev/null || true

  # Truncate large log files
  for logfile in /var/lib/docker/containers/*/*.log; do
    if [ -f "$logfile" ] && [ $(stat -c%s "$logfile" 2>/dev/null || echo 0) -gt 104857600 ]; then
      echo "[$(date)] Truncating large log: $logfile"
      sudo truncate -s 10M "$logfile" 2>/dev/null || true
    fi
  done

  # Truncate ClickHouse logs if they exist
  if [ -d "/var/lib/docker/volumes/langfuse_langfuse_clickhouse_logs/_data" ]; then
    find /var/lib/docker/volumes/langfuse_langfuse_clickhouse_logs/_data -name "*.log" -size +100M -exec sudo truncate -s 10M {} \; 2>/dev/null || true
  fi
}

# Main monitoring logic
main() {
  local usage=$(get_disk_usage)
  local available=$(get_available_space)
  local total=$(get_total_space)

  echo "[$(date)] Disk usage: ${usage}% (Available: ${available} / Total: ${total})"

  # Critical: Auto-cleanup + alert
  if [ "$usage" -ge "$AUTO_CLEANUP_THRESHOLD" ]; then
    send_slack_alert "CRITICAL" "Disk usage at ${usage}%! Running automatic cleanup..." "#FF0000" "$usage" "$available" "$total"
    run_cleanup

    # Check again after cleanup
    local new_usage=$(get_disk_usage)
    local new_available=$(get_available_space)

    if [ "$new_usage" -ge "$CRITICAL_THRESHOLD" ]; then
      send_slack_alert "CRITICAL" "After cleanup: ${new_usage}%. Manual intervention required!" "#FF0000" "$new_usage" "$new_available" "$total"
    else
      send_slack_alert "INFO" "Cleanup complete. Usage reduced from ${usage}% to ${new_usage}%." "#36C5F0" "$new_usage" "$new_available" "$total"
    fi

  # Critical threshold
  elif [ "$usage" -ge "$CRITICAL_THRESHOLD" ]; then
    send_slack_alert "CRITICAL" "Disk usage is critically high at ${usage}%!" "#FF0000" "$usage" "$available" "$total"

  # Warning threshold
  elif [ "$usage" -ge "$WARNING_THRESHOLD" ]; then
    send_slack_alert "WARNING" "Disk usage is elevated at ${usage}%." "#ECB22E" "$usage" "$available" "$total"
  fi
}

# Run main
main "$@"

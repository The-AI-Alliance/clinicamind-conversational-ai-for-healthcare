#!/bin/bash
# Verify EC2 Deployment Status
# Usage: ./scripts/verify-deployment.sh [EC2_IP]
#
# Checks:
# - Docker containers (LiveKit, SIP, Redis, MongoDB, MinIO)
# - PM2 processes (agent, dashboard-server)
# - SIP configuration (trunks, dispatch rules)
# - Agent registration status

set -e

EC2_IP="${1:-54.198.5.168}"
SSH_KEY="${HOME}/.ssh/conversational-dev-key.pem"
SSH_CMD="ssh -i $SSH_KEY -o StrictHostKeyChecking=no -o ConnectTimeout=5 ec2-user@$EC2_IP"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}=======================================${NC}"
echo -e "${BLUE}  Deployment Verification - $EC2_IP${NC}"
echo -e "${BLUE}=======================================${NC}"
echo ""

# Check SSH connectivity
echo -e "${YELLOW}Checking SSH connectivity...${NC}"
if ! $SSH_CMD "echo 'Connected'" &>/dev/null; then
    echo -e "${RED}✗ Cannot connect to EC2 at $EC2_IP${NC}"
    echo "  Make sure the instance is running and SSH key is correct"
    exit 1
fi
echo -e "${GREEN}✓ SSH connection OK${NC}"
echo ""

# Check Docker containers
echo -e "${YELLOW}Docker Containers:${NC}"
echo "─────────────────────────────────────────"
DOCKER_STATUS=$($SSH_CMD 'docker ps --format "{{.Names}}|{{.Status}}"' 2>/dev/null)

# Check each expected container (compatible with bash 3.x)
check_container() {
    local container=$1
    local label=$2
    local status=$(echo "$DOCKER_STATUS" | grep "^${container}|" | cut -d'|' -f2)
    if [[ -n "$status" ]]; then
        echo -e "${GREEN}✓${NC} ${label}: $status"
    else
        echo -e "${RED}✗${NC} ${label}: NOT RUNNING"
    fi
}

check_container "livekit" "LiveKit Server"
check_container "livekit-sip" "LiveKit SIP"
check_container "livekit-egress" "LiveKit Egress"
check_container "redis" "Redis"
check_container "mongodb" "MongoDB"
check_container "minio" "MinIO"
echo ""

# Check PM2 processes
echo -e "${YELLOW}PM2 Processes:${NC}"
echo "─────────────────────────────────────────"
PM2_STATUS=$($SSH_CMD 'pm2 jlist' 2>/dev/null)

# Parse PM2 JSON output
AGENT_STATUS=$(echo "$PM2_STATUS" | jq -r '.[] | select(.name == "livekit-agent") | "\(.pm2_env.status)|\(.pm2_env.pm_uptime)"' 2>/dev/null)
DASHBOARD_STATUS=$(echo "$PM2_STATUS" | jq -r '.[] | select(.name == "dashboard-server") | "\(.pm2_env.status)|\(.pm2_env.pm_uptime)"' 2>/dev/null)

if [[ -n "$AGENT_STATUS" ]]; then
    status=$(echo "$AGENT_STATUS" | cut -d'|' -f1)
    uptime_ms=$(echo "$AGENT_STATUS" | cut -d'|' -f2)
    uptime_min=$(( ($(date +%s) * 1000 - uptime_ms) / 60000 ))
    if [[ "$status" == "online" ]]; then
        echo -e "${GREEN}✓${NC} livekit-agent: $status (${uptime_min}m)"
    else
        echo -e "${RED}✗${NC} livekit-agent: $status"
    fi
else
    echo -e "${RED}✗${NC} livekit-agent: NOT FOUND"
fi

if [[ -n "$DASHBOARD_STATUS" ]]; then
    status=$(echo "$DASHBOARD_STATUS" | cut -d'|' -f1)
    uptime_ms=$(echo "$DASHBOARD_STATUS" | cut -d'|' -f2)
    uptime_hrs=$(( ($(date +%s) * 1000 - uptime_ms) / 3600000 ))
    if [[ "$status" == "online" ]]; then
        echo -e "${GREEN}✓${NC} dashboard-server: $status (${uptime_hrs}h)"
    else
        echo -e "${RED}✗${NC} dashboard-server: $status"
    fi
else
    echo -e "${RED}✗${NC} dashboard-server: NOT FOUND"
fi
echo ""

# Check SIP Configuration
echo -e "${YELLOW}SIP Configuration:${NC}"
echo "─────────────────────────────────────────"

# Source .env for API keys
if [[ -f .env ]]; then
    export $(grep -v '^#' .env | grep -E '^LIVEKIT_' | xargs)
fi

# Use Node.js to check SIP config
SIP_CHECK=$(LIVEKIT_URL="ws://$EC2_IP:7880" npx --yes tsx -e "
const { SipClient } = require('livekit-server-sdk');
const client = new SipClient('ws://$EC2_IP:7880', process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);

async function check() {
  try {
    const trunks = await client.listSipInboundTrunk();
    const rules = await client.listSipDispatchRule();

    const result = {
      trunks: trunks.map(t => ({
        id: t.sipTrunkId,
        name: t.name,
        numbers: t.numbers
      })),
      rules: rules.map(r => ({
        id: r.sipDispatchRuleId,
        name: r.name,
        trunkIds: r.trunkIds,
        roomPrefix: r.rule?.dispatchRuleIndividual?.roomPrefix
      }))
    };
    console.log(JSON.stringify(result));
  } catch (e) {
    console.log(JSON.stringify({ error: e.message }));
  }
}
check();
" 2>/dev/null)

if echo "$SIP_CHECK" | jq -e '.error' &>/dev/null; then
    echo -e "${RED}✗${NC} Failed to check SIP config: $(echo "$SIP_CHECK" | jq -r '.error')"
else
    # Parse trunks
    trunk_count=$(echo "$SIP_CHECK" | jq '.trunks | length')
    if [[ "$trunk_count" -gt 0 ]]; then
        echo -e "${GREEN}✓${NC} SIP Trunks: $trunk_count configured"
        echo "$SIP_CHECK" | jq -r '.trunks[] | "    \(.name): \(.numbers[0] // "no number") [\(.id)]"'
    else
        echo -e "${RED}✗${NC} No SIP trunks configured"
    fi

    # Parse rules
    rule_count=$(echo "$SIP_CHECK" | jq '.rules | length')
    if [[ "$rule_count" -gt 0 ]]; then
        echo -e "${GREEN}✓${NC} Dispatch Rules: $rule_count configured"
        echo "$SIP_CHECK" | jq -r '.rules[] | "    \(.name): prefix=\"\(.roomPrefix)\" [\(.id)]"'
    else
        echo -e "${RED}✗${NC} No dispatch rules configured"
    fi
fi
echo ""

# Check Agent Registration
echo -e "${YELLOW}Agent Status:${NC}"
echo "─────────────────────────────────────────"
AGENT_LOG=$($SSH_CMD 'tail -100 /home/ec2-user/.pm2/logs/livekit-agent-out.log 2>/dev/null | grep -E "(registered worker|starting worker|Turn detection configured)" | tail -5')

if echo "$AGENT_LOG" | grep -q "registered worker"; then
    worker_id=$(echo "$AGENT_LOG" | grep -A1 "registered worker" | grep "id:" | awk '{print $2}' | tr -d '"')
    echo -e "${GREEN}✓${NC} Agent registered with LiveKit"
    echo "    Worker ID: $worker_id"
else
    echo -e "${RED}✗${NC} Agent not registered"
fi

# Check for turn detection config in logs
TURN_CONFIG=$($SSH_CMD 'grep "Turn detection configured" /home/ec2-user/.pm2/logs/livekit-agent-out.log 2>/dev/null | tail -1')
if [[ -n "$TURN_CONFIG" ]]; then
    echo -e "${GREEN}✓${NC} Turn Detection: configured"
    # Parse JSON log line
    turn_mode=$(echo "$TURN_CONFIG" | grep -o '"useLiveKitTurnDetector":[^,}]*' | cut -d: -f2)
    eot_threshold=$(echo "$TURN_CONFIG" | grep -o '"eotThreshold":[^,}]*' | cut -d: -f2)
    if [[ "$turn_mode" == "true" ]]; then
        echo "    Mode: LiveKit MultilingualModel"
    else
        echo "    Mode: STT-based"
    fi
    [[ -n "$eot_threshold" ]] && echo "    EOT Threshold: $eot_threshold"
fi

# Check Krisp
if echo "$AGENT_LOG" | grep -q "krispEnabled.*true" || $SSH_CMD 'grep -q "TelephonyBackgroundVoiceCancellation loaded successfully" /home/ec2-user/.pm2/logs/livekit-agent-out.log 2>/dev/null'; then
    echo -e "${GREEN}✓${NC} Krisp Noise Cancellation: enabled"
else
    echo -e "${YELLOW}○${NC} Krisp Noise Cancellation: unknown"
fi
echo ""

# Summary
echo -e "${BLUE}=======================================${NC}"
echo -e "${BLUE}  Summary${NC}"
echo -e "${BLUE}=======================================${NC}"

# Get phone number from SIP config
PHONE_NUMBER=$(echo "$SIP_CHECK" | jq -r '.trunks[0].numbers[0] // "N/A"' 2>/dev/null)

echo -e "EC2 Instance:     $EC2_IP"
echo -e "Phone Number:     $PHONE_NUMBER"
echo -e "Dashboard:        https://main.dn2i69n9xainb.amplifyapp.com"
echo -e "LiveKit URL:      ws://$EC2_IP:7880"
echo ""
echo -e "${GREEN}Ready for test calls!${NC}"

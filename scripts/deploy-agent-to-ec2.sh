#!/bin/bash
set -e

# Deploy LiveKit agent to EC2
# This script syncs the code and starts the agent worker on EC2
#
# SECURITY NOTES:
# - API keys should be stored in AWS SSM Parameter Store or Secrets Manager
# - SSH access should be restricted to specific IPs in EC2 security group
# - Never commit actual API keys to version control
# - Use AWS IAM roles for production deployments

EC2_IP=${1:-54.198.5.168}
EC2_USER="ec2-user"
DEPLOY_DIR="/home/ec2-user/conversational-infra"
SSH_KEY="${HOME}/.ssh/conversational-dev-key.pem"

# Check for required environment variables
check_env_var() {
  if [ -z "${!1}" ]; then
    echo "ERROR: $1 environment variable is not set"
    echo "Please export $1 before running this script"
    exit 1
  fi
}

echo "Checking required environment variables..."
check_env_var "DEEPGRAM_API_KEY"
check_env_var "CARTESIA_API_KEY"
check_env_var "GROQ_API_KEY"

# Optional: LiveKit credentials (defaults for local development)
LIVEKIT_API_KEY=${LIVEKIT_API_KEY:-devkey}
LIVEKIT_API_SECRET=${LIVEKIT_API_SECRET:-devsecret}
LIVEKIT_SIP_TRUNK_ID=${LIVEKIT_SIP_TRUNK_ID:-}
LIVEKIT_SIP_DISPATCH_RULE_ID=${LIVEKIT_SIP_DISPATCH_RULE_ID:-}

echo "Deploying agent to EC2 at ${EC2_IP}..."

# Sync code to EC2 (exclude node_modules and build artifacts)
echo "Syncing code..."
rsync -avz --delete \
  -e "ssh -i ${SSH_KEY}" \
  --exclude 'node_modules' \
  --exclude '.git' \
  --exclude 'dist' \
  --exclude '*.log' \
  --exclude '.env' \
  --exclude '.env.local' \
  ./ ${EC2_USER}@${EC2_IP}:${DEPLOY_DIR}/

# Create production .env file from environment variables
echo "Creating production .env from environment variables..."
cat > /tmp/agent.env << ENVEOF
# Environment
NODE_ENV=production

# LiveKit Configuration (localhost since running on same EC2 instance)
LIVEKIT_URL=ws://localhost:7880
LIVEKIT_API_KEY=${LIVEKIT_API_KEY}
LIVEKIT_API_SECRET=${LIVEKIT_API_SECRET}

# LiveKit SIP Configuration
LIVEKIT_SIP_TRUNK_ID=${LIVEKIT_SIP_TRUNK_ID}
LIVEKIT_SIP_DISPATCH_RULE_ID=${LIVEKIT_SIP_DISPATCH_RULE_ID}

# Deepgram Configuration
DEEPGRAM_API_KEY=${DEEPGRAM_API_KEY}

# Cartesia Configuration
CARTESIA_API_KEY=${CARTESIA_API_KEY}
CARTESIA_VOICE_ID=${CARTESIA_VOICE_ID:-f9836c6e-a0bd-460e-9d3c-f7299fa60f94}

# Groq Config
GROQ_API_KEY=${GROQ_API_KEY}

# Redis Configuration (localhost)
REDIS_URL=redis://localhost:6379

# MongoDB Configuration (localhost)
MONGODB_URL=mongodb://localhost:27017/clinicamind

# S3/MinIO Configuration (localhost)
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings
S3_REGION=us-east-1

# Backend URL (optional - for appointment lookup)
BACKEND_URL=${BACKEND_URL:-http://localhost:3000}

# Observability
LOG_LEVEL=info
METRICS_PORT=9090

# Langfuse Configuration (AI observability)
LANGFUSE_PUBLIC_KEY=${LANGFUSE_PUBLIC_KEY:-}
LANGFUSE_SECRET_KEY=${LANGFUSE_SECRET_KEY:-}
LANGFUSE_BASE_URL=${LANGFUSE_BASE_URL:-}

# Pyannote Speaker Diarization (optional)
PYANNOTE_API_KEY=${PYANNOTE_API_KEY:-}
PYANNOTE_MODE=${PYANNOTE_MODE:-cloud}
# PYANNOTE_SELF_HOSTED_URL only needed for self-hosted mode (omit for cloud)

# Slack/Discord Alerting (optional)
SLACK_WEBHOOK_URL=${SLACK_WEBHOOK_URL:-}
ALERT_LATENCY_THRESHOLD_MS=${ALERT_LATENCY_THRESHOLD_MS:-3000}
ALERT_ON_CRASH=${ALERT_ON_CRASH:-true}
ALERT_ON_CALL_FAILURE=${ALERT_ON_CALL_FAILURE:-true}

# Infrastructure identification
INFRA_SOURCE=ec2
ENVEOF

scp -i ${SSH_KEY} /tmp/agent.env ${EC2_USER}@${EC2_IP}:${DEPLOY_DIR}/.env
rm /tmp/agent.env

# Install dependencies and start agent on EC2
echo "Installing dependencies and starting agent..."
ssh -i ${SSH_KEY} ${EC2_USER}@${EC2_IP} << 'EOF'
cd /home/ec2-user/conversational-infra

# Install Node.js if not present (Amazon Linux 2023)
if ! command -v node &> /dev/null; then
  echo "Installing Node.js..."
  curl -fsSL https://rpm.nodesource.com/setup_20.x | sudo bash -
  sudo dnf install -y nodejs
fi

# Install pnpm if not present
if ! command -v pnpm &> /dev/null; then
  echo "Installing pnpm..."
  sudo npm install -g pnpm
fi

# Install dependencies
echo "Installing dependencies..."
pnpm install

# Download model files for turn detection, silero, etc.
echo "Downloading model files..."
npx tsx workers/livekit-agent.ts download-files

# Fix turn detector model path (huggingface downloads to .cache but looks in models)
echo "Fixing model paths..."
TRANSFORMERS_PATH="node_modules/.pnpm/@huggingface+transformers@3.7.2/node_modules/@huggingface/transformers"
if [ -d "$TRANSFORMERS_PATH/.cache/livekit/turn-detector" ]; then
  mkdir -p "$TRANSFORMERS_PATH/models/livekit"
  # Find the latest version directory and symlink it
  LATEST_VERSION=$(ls -1 "$TRANSFORMERS_PATH/.cache/livekit/turn-detector" | grep "en" | sort -V | tail -1)
  if [ -n "$LATEST_VERSION" ]; then
    ln -sf "../../.cache/livekit/turn-detector/$LATEST_VERSION" "$TRANSFORMERS_PATH/models/livekit/turn-detector"
    echo "Linked turn-detector model: $LATEST_VERSION"
  fi
fi

# Stop existing agent if running
echo "Stopping existing agent..."
pkill -f "tsx workers/livekit-agent.ts" || true
pkill -f "pnpm.*livekit-agent" || true

# Start agent with PM2 for process management
if ! command -v pm2 &> /dev/null; then
  echo "Installing PM2..."
  sudo npm install -g pm2
fi

echo "Starting agent with PM2..."
pm2 delete livekit-agent || true
pm2 start pnpm --name livekit-agent -- agent:livekit:dev
pm2 save

echo "Agent deployed and running!"
pm2 status
EOF

# Ensure SIP configuration is in place
echo "Ensuring SIP configuration..."
LIVEKIT_URL="ws://${EC2_IP}:7880" \
LIVEKIT_API_KEY="${LIVEKIT_API_KEY}" \
LIVEKIT_API_SECRET="${LIVEKIT_API_SECRET}" \
npx tsx scripts/ensure-sip-config.ts

echo ""
echo "=== Deployment Complete ==="
echo "Agent is running on EC2 at ${EC2_IP}"
echo ""
echo "Useful commands:"
echo "  ssh -i ${SSH_KEY} ${EC2_USER}@${EC2_IP} 'pm2 logs livekit-agent'  # View logs"
echo "  ssh -i ${SSH_KEY} ${EC2_USER}@${EC2_IP} 'pm2 restart livekit-agent'  # Restart"
echo "  ssh -i ${SSH_KEY} ${EC2_USER}@${EC2_IP} 'pm2 stop livekit-agent'  # Stop"
echo ""
echo "SECURITY REMINDER: Ensure SSH access is restricted in your EC2 security group!"

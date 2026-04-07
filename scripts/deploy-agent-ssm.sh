#!/bin/bash
set -e

# Deploy LiveKit agent to EC2 via AWS SSM (no SSH required)
# Works from any location without IP whitelisting
#
# Prerequisites:
# - AWS CLI configured with 'dev' profile
# - EC2 instance has IAM role with AmazonSSMManagedInstanceCore policy
# - Code is pushed to GitHub (uses git pull for sync)

INSTANCE_ID=${1:-i-064009c311699ae7a}
AWS_PROFILE=${AWS_PROFILE:-dev}
DEPLOY_DIR="/home/ec2-user/conversational-infra"
GIT_BRANCH=${GIT_BRANCH:-feat/langfuse}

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

# Helper function to run command via SSM and wait for result
run_ssm_command() {
  local command="$1"
  local timeout="${2:-300}"

  echo "Running: ${command:0:80}..."

  local cmd_id=$(aws ssm send-command \
    --profile "$AWS_PROFILE" \
    --instance-ids "$INSTANCE_ID" \
    --document-name "AWS-RunShellScript" \
    --parameters "commands=[\"$command\"]" \
    --timeout-seconds "$timeout" \
    --output text \
    --query 'Command.CommandId')

  # Wait for command to complete
  local status="InProgress"
  while [ "$status" = "InProgress" ] || [ "$status" = "Pending" ]; do
    sleep 2
    status=$(aws ssm get-command-invocation \
      --profile "$AWS_PROFILE" \
      --command-id "$cmd_id" \
      --instance-id "$INSTANCE_ID" \
      --query 'Status' \
      --output text 2>/dev/null || echo "InProgress")
  done

  # Get output
  local output=$(aws ssm get-command-invocation \
    --profile "$AWS_PROFILE" \
    --command-id "$cmd_id" \
    --instance-id "$INSTANCE_ID" \
    --query '[StandardOutputContent,StandardErrorContent]' \
    --output text)

  if [ "$status" != "Success" ]; then
    echo "Command failed with status: $status"
    echo "$output"
    return 1
  fi

  echo "$output"
}

echo "Deploying agent to EC2 instance ${INSTANCE_ID} via SSM..."
echo "Using AWS profile: ${AWS_PROFILE}"

# Verify instance is accessible via SSM
echo "Verifying SSM connectivity..."
PING_STATUS=$(aws ssm describe-instance-information \
  --profile "$AWS_PROFILE" \
  --filters "Key=InstanceIds,Values=$INSTANCE_ID" \
  --query 'InstanceInformationList[0].PingStatus' \
  --output text)

if [ "$PING_STATUS" != "Online" ]; then
  echo "ERROR: Instance $INSTANCE_ID is not online in SSM (status: $PING_STATUS)"
  exit 1
fi
echo "Instance is online."

# Pull latest code from GitHub
echo ""
echo "=== Pulling latest code from GitHub ==="
run_ssm_command "cd $DEPLOY_DIR && git fetch origin && git checkout $GIT_BRANCH && git pull origin $GIT_BRANCH"

# Create .env file with environment variables
echo ""
echo "=== Creating .env file ==="
ENV_CONTENT="# Environment
NODE_ENV=production

# LiveKit Configuration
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

# Redis Configuration
REDIS_URL=redis://localhost:6379

# MongoDB Configuration
MONGODB_URL=mongodb://localhost:27017/clinicamind

# S3/MinIO Configuration
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_BUCKET=recordings
S3_REGION=us-east-1

# Backend URL
BACKEND_URL=${BACKEND_URL:-http://localhost:3000}

# Observability
LOG_LEVEL=info
METRICS_PORT=9090

# Langfuse
LANGFUSE_PUBLIC_KEY=${LANGFUSE_PUBLIC_KEY:-}
LANGFUSE_SECRET_KEY=${LANGFUSE_SECRET_KEY:-}
LANGFUSE_BASE_URL=${LANGFUSE_BASE_URL:-}

# Infrastructure identification
INFRA_SOURCE=ec2"

# Write .env via SSM (escape for shell)
run_ssm_command "cat > $DEPLOY_DIR/.env << 'ENVEOF'
$ENV_CONTENT
ENVEOF"

# Install dependencies
echo ""
echo "=== Installing dependencies ==="
run_ssm_command "cd $DEPLOY_DIR && pnpm install" 600

# Restart agent with PM2
echo ""
echo "=== Restarting agent ==="
run_ssm_command "cd $DEPLOY_DIR && pm2 delete livekit-agent 2>/dev/null || true && pm2 start pnpm --name livekit-agent -- agent:livekit:dev && pm2 save"

# Show status
echo ""
echo "=== Agent Status ==="
run_ssm_command "pm2 status"

echo ""
echo "=== Deployment Complete ==="
echo "Agent is running on EC2 instance ${INSTANCE_ID}"
echo ""
echo "Useful commands:"
echo "  ./scripts/deploy-agent-ssm.sh                    # Deploy"
echo "  aws ssm start-session --profile dev --target $INSTANCE_ID  # Interactive shell"
echo ""
echo "View logs:"
echo "  aws ssm send-command --profile dev --instance-ids $INSTANCE_ID --document-name AWS-RunShellScript --parameters 'commands=[\"pm2 logs livekit-agent --lines 50\"]'"

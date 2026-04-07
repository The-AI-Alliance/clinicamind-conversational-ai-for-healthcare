#!/bin/bash
set -e

# ClinicaMind Conversational Infrastructure - EC2 Bootstrap Script
# This script is executed once when the EC2 instance is first launched

echo "Starting bootstrap at $(date)"

# Update system
dnf update -y

# Install Node.js 20
curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
dnf install -y nodejs

# Install pnpm
npm install -g pnpm

# Install PM2 for process management
npm install -g pm2

# Install Docker for LiveKit and Redis
dnf install -y docker
systemctl enable docker
systemctl start docker

# Add ec2-user to docker group
usermod -aG docker ec2-user

# Install Docker Compose
curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
chmod +x /usr/local/bin/docker-compose

# Create app directory
mkdir -p /home/ec2-user/conversational-infra
chown ec2-user:ec2-user /home/ec2-user/conversational-infra

# Create environment file with SSM parameters
cat > /home/ec2-user/fetch-env.sh << 'FETCH_SCRIPT'
#!/bin/bash
# Fetch secrets from SSM Parameter Store

AWS_REGION="${aws_region}"
PROJECT_NAME="${project_name}"

# Function to get SSM parameter
get_param() {
  aws ssm get-parameter --name "$1" --with-decryption --query 'Parameter.Value' --output text --region $AWS_REGION 2>/dev/null || echo ""
}

# Fetch all secrets
DEEPGRAM_API_KEY=$(get_param "/$PROJECT_NAME/deepgram-api-key")
CARTESIA_API_KEY=$(get_param "/$PROJECT_NAME/cartesia-api-key")
GROQ_API_KEY=$(get_param "/$PROJECT_NAME/groq-api-key")
LIVEKIT_API_KEY=$(get_param "/$PROJECT_NAME/livekit-api-key")
LIVEKIT_API_SECRET=$(get_param "/$PROJECT_NAME/livekit-api-secret")

# Generate .env file
cat > /home/ec2-user/conversational-infra/.env << ENVEOF
# Environment
NODE_ENV=production

# LiveKit Configuration
LIVEKIT_URL=${livekit_url}
LIVEKIT_API_KEY=$LIVEKIT_API_KEY
LIVEKIT_API_SECRET=$LIVEKIT_API_SECRET

# LiveKit SIP Configuration
LIVEKIT_SIP_TRUNK_ID=${livekit_sip_trunk_id}
LIVEKIT_SIP_DISPATCH_RULE_ID=${livekit_sip_dispatch_rule_id}

# Deepgram Configuration
DEEPGRAM_API_KEY=$DEEPGRAM_API_KEY

# Cartesia Configuration
CARTESIA_API_KEY=$CARTESIA_API_KEY
CARTESIA_VOICE_ID=${cartesia_voice_id}

# Groq Configuration
GROQ_API_KEY=$GROQ_API_KEY

# Redis Configuration (local Docker container)
REDIS_URL=redis://localhost:6379

# Observability
LOG_LEVEL=info
METRICS_PORT=9090
ENVEOF

chown ec2-user:ec2-user /home/ec2-user/conversational-infra/.env
chmod 600 /home/ec2-user/conversational-infra/.env

echo "Environment file created successfully"
FETCH_SCRIPT

chmod +x /home/ec2-user/fetch-env.sh
chown ec2-user:ec2-user /home/ec2-user/fetch-env.sh

# Create docker-compose for local services
cat > /home/ec2-user/docker-compose.yml << 'DOCKER_COMPOSE'
version: '3.8'

services:
  livekit:
    image: livekit/livekit-server:latest
    ports:
      - "7880:7880"
      - "7881:7881"
      - "5060:5060/udp"
      - "10000-10100:10000-10100/udp"
    environment:
      - LIVEKIT_KEYS=devkey:devsecret
      - LIVEKIT_LOG_LEVEL=info
    restart: unless-stopped

  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    command: redis-server --appendonly yes
    restart: unless-stopped

volumes:
  redis_data:
DOCKER_COMPOSE

chown ec2-user:ec2-user /home/ec2-user/docker-compose.yml

# Create startup script
cat > /home/ec2-user/start-services.sh << 'START_SCRIPT'
#!/bin/bash
set -e

echo "Starting local services..."

# Start Docker services
cd /home/ec2-user
docker-compose up -d

# Wait for Redis to be ready
echo "Waiting for Redis..."
until docker-compose exec -T redis redis-cli ping | grep -q PONG; do
  sleep 1
done
echo "Redis is ready"

# Fetch environment from SSM
echo "Fetching environment from SSM..."
/home/ec2-user/fetch-env.sh

echo "Services started successfully"
START_SCRIPT

chmod +x /home/ec2-user/start-services.sh
chown ec2-user:ec2-user /home/ec2-user/start-services.sh

# Set up PM2 startup script
sudo -u ec2-user bash -c 'pm2 startup systemd -u ec2-user --hp /home/ec2-user'

# Create systemd service to run startup script on boot
cat > /etc/systemd/system/conversational-infra.service << 'SYSTEMD'
[Unit]
Description=ClinicaMind Conversational Infrastructure
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
User=ec2-user
WorkingDirectory=/home/ec2-user
ExecStart=/home/ec2-user/start-services.sh

[Install]
WantedBy=multi-user.target
SYSTEMD

systemctl daemon-reload
systemctl enable conversational-infra.service

# Initial startup
sudo -u ec2-user /home/ec2-user/start-services.sh || true

echo "Bootstrap completed at $(date)"

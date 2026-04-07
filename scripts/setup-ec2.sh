#!/bin/bash
# Setup script for EC2 development instance (Option B: Infrastructure only)
# Agent runs locally, connecting to remote LiveKit/SIP/Redis

set -e

# Configuration
INSTANCE_NAME="conversational-dev"
REGION="us-east-1"
INSTANCE_TYPE="t3.small"  # ~$15/mo, 2 vCPU, 2GB RAM
KEY_NAME="conversational-dev-key"
SECURITY_GROUP_NAME="conversational-dev-sg"

# Tags for resource identification
PROJECT_TAG="clinicamind-voice"
ENVIRONMENT_TAG="development"
COMPONENT_TAG="livekit-sip"

echo "=== EC2 Setup for LiveKit SIP Development ==="
echo ""
echo "This will create:"
echo "  - EC2 instance: $INSTANCE_TYPE (~\$15/mo)"
echo "  - Elastic IP (free when attached)"
echo "  - Security group with SIP/RTP ports"
echo ""

# Check AWS CLI
if ! command -v aws &> /dev/null; then
    echo "Error: AWS CLI not installed. Install with: brew install awscli"
    exit 1
fi

# Get latest Amazon Linux 2023 AMI
echo "Finding latest Amazon Linux 2023 AMI..."
AMI_ID=$(aws ec2 describe-images \
    --region "$REGION" \
    --owners amazon \
    --filters "Name=name,Values=al2023-ami-2023*-x86_64" "Name=state,Values=available" \
    --query 'sort_by(Images, &CreationDate)[-1].ImageId' \
    --output text)
echo "Using AMI: $AMI_ID"

# Check if key pair exists locally
if [ ! -f ~/.ssh/${KEY_NAME}.pem ]; then
    echo "Creating SSH key pair..."
    # Delete any existing key pair in AWS with same name
    aws ec2 delete-key-pair --key-name "$KEY_NAME" --region "$REGION" 2>/dev/null || true

    aws ec2 create-key-pair \
        --key-name "$KEY_NAME" \
        --key-type rsa \
        --region "$REGION" \
        --query 'KeyMaterial' \
        --output text > ~/.ssh/${KEY_NAME}.pem
    chmod 400 ~/.ssh/${KEY_NAME}.pem
    echo "SSH key saved to ~/.ssh/${KEY_NAME}.pem"
else
    echo "Using existing SSH key: ~/.ssh/${KEY_NAME}.pem"
    # Verify key exists in AWS
    if ! aws ec2 describe-key-pairs --key-names "$KEY_NAME" --region "$REGION" &>/dev/null; then
        echo "Key exists locally but not in AWS. Recreating..."
        rm ~/.ssh/${KEY_NAME}.pem
        aws ec2 create-key-pair \
            --key-name "$KEY_NAME" \
            --key-type rsa \
            --region "$REGION" \
            --query 'KeyMaterial' \
            --output text > ~/.ssh/${KEY_NAME}.pem
        chmod 400 ~/.ssh/${KEY_NAME}.pem
        echo "SSH key recreated and saved to ~/.ssh/${KEY_NAME}.pem"
    fi
fi

# Get default VPC
VPC_ID=$(aws ec2 describe-vpcs \
    --region "$REGION" \
    --filters "Name=isDefault,Values=true" \
    --query 'Vpcs[0].VpcId' \
    --output text)

echo "Using VPC: $VPC_ID"

# Create or get security group
SG_ID=$(aws ec2 describe-security-groups \
    --region "$REGION" \
    --filters "Name=group-name,Values=$SECURITY_GROUP_NAME" \
    --query 'SecurityGroups[0].GroupId' \
    --output text 2>/dev/null || echo "None")

if [ "$SG_ID" == "None" ] || [ -z "$SG_ID" ]; then
    echo "Creating security group..."
    SG_ID=$(aws ec2 create-security-group \
        --group-name "$SECURITY_GROUP_NAME" \
        --description "LiveKit SIP development security group" \
        --vpc-id "$VPC_ID" \
        --region "$REGION" \
        --tag-specifications "ResourceType=security-group,Tags=[{Key=Name,Value=$SECURITY_GROUP_NAME},{Key=Project,Value=$PROJECT_TAG},{Key=Environment,Value=$ENVIRONMENT_TAG},{Key=Component,Value=$COMPONENT_TAG}]" \
        --query 'GroupId' \
        --output text)

    echo "Configuring security group rules..."

    # SSH
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol tcp \
        --port 22 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # LiveKit HTTP/WebSocket
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol tcp \
        --port 7880 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # LiveKit WebRTC TCP
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol tcp \
        --port 7881 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # SIP TCP
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol tcp \
        --port 5060 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # SIP UDP
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol udp \
        --port 5060 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # RTP UDP range (10000-20000)
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol udp \
        --port 10000-20000 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    # Redis (for local agent connection)
    aws ec2 authorize-security-group-ingress \
        --group-id "$SG_ID" \
        --protocol tcp \
        --port 6379 \
        --cidr 0.0.0.0/0 \
        --region "$REGION" 2>/dev/null || true

    echo "Security group created: $SG_ID"
else
    echo "Using existing security group: $SG_ID"
fi

# User data script to install Docker
USER_DATA=$(cat <<'EOF'
#!/bin/bash
# Install Docker
dnf update -y
dnf install -y docker git
systemctl enable docker
systemctl start docker
usermod -aG docker ec2-user

# Install Docker Compose
DOCKER_COMPOSE_VERSION="v2.24.0"
curl -L "https://github.com/docker/compose/releases/download/${DOCKER_COMPOSE_VERSION}/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
chmod +x /usr/local/bin/docker-compose

# Create app directory
mkdir -p /home/ec2-user/conversational-infra
chown ec2-user:ec2-user /home/ec2-user/conversational-infra

echo "Setup complete!" > /home/ec2-user/setup-complete.txt
EOF
)

# Check if instance already exists
EXISTING_INSTANCE=$(aws ec2 describe-instances \
    --region "$REGION" \
    --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=instance-state-name,Values=running,pending,stopped" \
    --query 'Reservations[0].Instances[0].InstanceId' \
    --output text 2>/dev/null || echo "None")

if [ "$EXISTING_INSTANCE" != "None" ] && [ -n "$EXISTING_INSTANCE" ]; then
    echo ""
    echo "Instance '$INSTANCE_NAME' already exists: $EXISTING_INSTANCE"

    # Get public IP
    PUBLIC_IP=$(aws ec2 describe-instances \
        --region "$REGION" \
        --instance-ids "$EXISTING_INSTANCE" \
        --query 'Reservations[0].Instances[0].PublicIpAddress' \
        --output text)

    echo "Public IP: $PUBLIC_IP"
    echo ""
    echo "SSH: ssh -i ~/.ssh/${KEY_NAME}.pem ec2-user@$PUBLIC_IP"
    exit 0
fi

# Launch instance
echo "Launching EC2 instance..."
INSTANCE_ID=$(aws ec2 run-instances \
    --image-id "$AMI_ID" \
    --instance-type "$INSTANCE_TYPE" \
    --key-name "$KEY_NAME" \
    --security-group-ids "$SG_ID" \
    --user-data "$USER_DATA" \
    --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$INSTANCE_NAME},{Key=Project,Value=$PROJECT_TAG},{Key=Environment,Value=$ENVIRONMENT_TAG},{Key=Component,Value=$COMPONENT_TAG}]" "ResourceType=volume,Tags=[{Key=Name,Value=$INSTANCE_NAME-volume},{Key=Project,Value=$PROJECT_TAG},{Key=Environment,Value=$ENVIRONMENT_TAG},{Key=Component,Value=$COMPONENT_TAG}]" \
    --region "$REGION" \
    --query 'Instances[0].InstanceId' \
    --output text)

echo "Instance launched: $INSTANCE_ID"
echo "Waiting for instance to be running..."

aws ec2 wait instance-running --instance-ids "$INSTANCE_ID" --region "$REGION"

# Allocate and associate Elastic IP
echo "Allocating Elastic IP..."
ALLOCATION_ID=$(aws ec2 allocate-address \
    --domain vpc \
    --region "$REGION" \
    --query 'AllocationId' \
    --output text)

ELASTIC_IP=$(aws ec2 describe-addresses \
    --allocation-ids "$ALLOCATION_ID" \
    --region "$REGION" \
    --query 'Addresses[0].PublicIp' \
    --output text)

echo "Associating Elastic IP: $ELASTIC_IP"
aws ec2 associate-address \
    --instance-id "$INSTANCE_ID" \
    --allocation-id "$ALLOCATION_ID" \
    --region "$REGION"

# Tag the Elastic IP
aws ec2 create-tags \
    --resources "$ALLOCATION_ID" \
    --tags "Key=Name,Value=$INSTANCE_NAME-eip" "Key=Project,Value=$PROJECT_TAG" "Key=Environment,Value=$ENVIRONMENT_TAG" "Key=Component,Value=$COMPONENT_TAG" \
    --region "$REGION"

echo ""
echo "=== Setup Complete ==="
echo ""
echo "Instance ID: $INSTANCE_ID"
echo "Elastic IP: $ELASTIC_IP"
echo "SSH: ssh -i ~/.ssh/${KEY_NAME}.pem ec2-user@$ELASTIC_IP"
echo ""
echo "Wait ~2 minutes for Docker to install, then:"
echo ""
echo "1. Deploy infrastructure:"
echo "   ./scripts/deploy-ec2.sh sync"
echo "   ./scripts/deploy-ec2.sh start"
echo ""
echo "2. Configure Twilio SIP trunk:"
echo "   pnpm tsx scripts/setup-sip.ts $ELASTIC_IP:5060"
echo ""
echo "3. Run agent locally:"
echo "   LIVEKIT_URL=ws://$ELASTIC_IP:7880 pnpm agent:livekit:dev"
echo ""
echo "Monthly cost: ~\$17 (t3.small + EIP + storage)"

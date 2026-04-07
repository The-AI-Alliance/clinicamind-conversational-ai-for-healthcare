#!/bin/bash
# Deploy/manage EC2 infrastructure for LiveKit SIP
# Usage: ./scripts/deploy-ec2.sh [sync|start|stop|logs|ssh|status|destroy]

set -e

INSTANCE_NAME="conversational-dev"
REGION="us-east-1"
KEY_NAME="conversational-dev-key"
SSH_KEY="$HOME/.ssh/${KEY_NAME}.pem"
REMOTE_DIR="/home/ec2-user/conversational-infra"

# Get instance info
get_instance_info() {
    aws ec2 describe-instances \
        --region "$REGION" \
        --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=instance-state-name,Values=running,pending,stopped" \
        --query 'Reservations[0].Instances[0]' \
        --output json 2>/dev/null
}

get_public_ip() {
    aws ec2 describe-instances \
        --region "$REGION" \
        --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=instance-state-name,Values=running" \
        --query 'Reservations[0].Instances[0].PublicIpAddress' \
        --output text 2>/dev/null
}

PUBLIC_IP=$(get_public_ip)

if [ -z "$PUBLIC_IP" ] || [ "$PUBLIC_IP" == "None" ]; then
    if [ "$1" != "status" ] && [ "$1" != "destroy" ]; then
        echo "Error: Instance '$INSTANCE_NAME' not running. Run setup-ec2.sh first."
        exit 1
    fi
fi

SSH_CMD="ssh -i $SSH_KEY -o StrictHostKeyChecking=no ec2-user@$PUBLIC_IP"
RSYNC_SSH="ssh -i $SSH_KEY -o StrictHostKeyChecking=no"

case "${1:-help}" in
    sync)
        echo "Syncing infrastructure files to $PUBLIC_IP..."

        # Only sync what's needed for infrastructure
        rsync -avz --progress \
            --include='docker-compose.ec2.yml' \
            --include='config/***' \
            --exclude='node_modules' \
            --exclude='.git' \
            --exclude='dist' \
            --exclude='src' \
            --exclude='workers' \
            --exclude='tests' \
            --exclude='scripts' \
            --exclude='*.ts' \
            --exclude='*.md' \
            -e "$RSYNC_SSH" \
            . "ec2-user@$PUBLIC_IP:$REMOTE_DIR/"

        echo ""
        echo "Infrastructure synced!"
        ;;

    start)
        echo "Starting infrastructure on $PUBLIC_IP..."
        $SSH_CMD "cd $REMOTE_DIR && docker-compose -f docker-compose.ec2.yml up -d"

        echo ""
        echo "Infrastructure started!"
        echo ""
        echo "LiveKit URL: ws://$PUBLIC_IP:7880"
        echo "Redis URL: redis://$PUBLIC_IP:6379"
        echo ""
        echo "Run agent locally with:"
        echo "  LIVEKIT_URL=ws://$PUBLIC_IP:7880 REDIS_URL=redis://$PUBLIC_IP:6379 pnpm agent:livekit:dev"
        ;;

    stop)
        echo "Stopping infrastructure on $PUBLIC_IP..."
        $SSH_CMD "cd $REMOTE_DIR && docker-compose -f docker-compose.ec2.yml down"
        ;;

    restart)
        echo "Restarting infrastructure on $PUBLIC_IP..."
        $SSH_CMD "cd $REMOTE_DIR && docker-compose -f docker-compose.ec2.yml restart"
        ;;

    logs)
        SERVICE="${2:-}"
        if [ -n "$SERVICE" ]; then
            $SSH_CMD "cd $REMOTE_DIR && docker-compose -f docker-compose.ec2.yml logs -f $SERVICE"
        else
            $SSH_CMD "cd $REMOTE_DIR && docker-compose -f docker-compose.ec2.yml logs -f"
        fi
        ;;

    ssh)
        echo "Connecting to $PUBLIC_IP..."
        $SSH_CMD
        ;;

    status)
        INSTANCE_INFO=$(get_instance_info)
        if [ -z "$INSTANCE_INFO" ] || [ "$INSTANCE_INFO" == "null" ]; then
            echo "No instance found with name: $INSTANCE_NAME"
            exit 1
        fi

        INSTANCE_ID=$(echo "$INSTANCE_INFO" | jq -r '.InstanceId')
        STATE=$(echo "$INSTANCE_INFO" | jq -r '.State.Name')
        PUBLIC_IP=$(echo "$INSTANCE_INFO" | jq -r '.PublicIpAddress // "N/A"')
        INSTANCE_TYPE=$(echo "$INSTANCE_INFO" | jq -r '.InstanceType')

        echo "Instance: $INSTANCE_NAME"
        echo "ID: $INSTANCE_ID"
        echo "State: $STATE"
        echo "Type: $INSTANCE_TYPE"
        echo "Public IP: $PUBLIC_IP"
        echo ""

        if [ "$STATE" == "running" ] && [ "$PUBLIC_IP" != "N/A" ]; then
            echo "Checking Docker containers..."
            $SSH_CMD "docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'" 2>/dev/null || echo "(SSH not ready yet)"
        fi
        ;;

    setup-twilio)
        echo ""
        echo "=== Twilio SIP Configuration ==="
        echo ""
        echo "Run this command to configure Twilio:"
        echo ""
        echo "  pnpm tsx scripts/setup-sip.ts $PUBLIC_IP:5060"
        echo ""
        echo "Or manually set your SIP trunk origination URI to:"
        echo ""
        echo "  sip:$PUBLIC_IP:5060;transport=udp"
        echo ""
        ;;

    destroy)
        echo "WARNING: This will terminate the EC2 instance and release the Elastic IP!"
        read -p "Type 'yes' to confirm: " confirm
        if [ "$confirm" == "yes" ]; then
            # Get instance ID
            INSTANCE_ID=$(aws ec2 describe-instances \
                --region "$REGION" \
                --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=instance-state-name,Values=running,pending,stopped" \
                --query 'Reservations[0].Instances[0].InstanceId' \
                --output text)

            if [ -n "$INSTANCE_ID" ] && [ "$INSTANCE_ID" != "None" ]; then
                echo "Terminating instance: $INSTANCE_ID"
                aws ec2 terminate-instances --instance-ids "$INSTANCE_ID" --region "$REGION"
            fi

            # Release Elastic IP
            ALLOCATION_ID=$(aws ec2 describe-addresses \
                --region "$REGION" \
                --filters "Name=tag:Name,Values=$INSTANCE_NAME-eip" \
                --query 'Addresses[0].AllocationId' \
                --output text 2>/dev/null)

            if [ -n "$ALLOCATION_ID" ] && [ "$ALLOCATION_ID" != "None" ]; then
                echo "Releasing Elastic IP: $ALLOCATION_ID"
                aws ec2 release-address --allocation-id "$ALLOCATION_ID" --region "$REGION"
            fi

            echo "Resources destroyed."
        else
            echo "Aborted."
        fi
        ;;

    *)
        echo "Usage: $0 [command]"
        echo ""
        echo "Commands:"
        echo "  sync         - Sync infrastructure files to EC2"
        echo "  start        - Start Docker containers (LiveKit, SIP, Redis)"
        echo "  stop         - Stop Docker containers"
        echo "  restart      - Restart Docker containers"
        echo "  logs [svc]   - View logs (optionally for specific service)"
        echo "  ssh          - SSH into the instance"
        echo "  status       - Show instance and container status"
        echo "  setup-twilio - Show Twilio configuration instructions"
        echo "  destroy      - Terminate instance and release Elastic IP"
        echo ""
        if [ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" != "None" ]; then
            echo "Instance: $INSTANCE_NAME ($PUBLIC_IP)"
        fi
        ;;
esac

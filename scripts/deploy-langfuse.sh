#!/bin/bash
# Deploy/manage Langfuse on EC2
# Usage: ./scripts/deploy-langfuse.sh [setup|start|stop|logs|status|generate-secrets]

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
LANGFUSE_DIR="$PROJECT_ROOT/infra/langfuse"

INSTANCE_NAME="langfuse-dev"
REGION="us-east-1"
AWS_PROFILE="dev"
KEY_NAME="conversational-dev-key"
SSH_KEY="$HOME/.ssh/${KEY_NAME}.pem"
REMOTE_LANGFUSE_DIR="/home/ec2-user/langfuse"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

get_public_ip() {
    aws ec2 describe-instances \
        --region "$REGION" --profile "$AWS_PROFILE" \
        --filters "Name=tag:Name,Values=$INSTANCE_NAME" "Name=instance-state-name,Values=running" \
        --query 'Reservations[0].Instances[0].PublicIpAddress' \
        --output text 2>/dev/null
}

PUBLIC_IP=$(get_public_ip)
SSH_CMD="ssh -i $SSH_KEY -o StrictHostKeyChecking=no ec2-user@$PUBLIC_IP"
RSYNC_SSH="ssh -i $SSH_KEY -o StrictHostKeyChecking=no"

check_instance() {
    if [ -z "$PUBLIC_IP" ] || [ "$PUBLIC_IP" == "None" ]; then
        echo -e "${RED}Error: Instance '$INSTANCE_NAME' not running.${NC}"
        echo "Run setup-ec2.sh first or check AWS console."
        exit 1
    fi
}

case "${1:-help}" in
    generate-secrets)
        echo -e "${GREEN}Generating Langfuse secrets...${NC}"
        echo ""
        echo "Add these to your .env file:"
        echo ""
        echo "LANGFUSE_SALT=$(openssl rand -hex 16)"
        echo "LANGFUSE_ENCRYPTION_KEY=$(openssl rand -hex 32)"
        echo "LANGFUSE_NEXTAUTH_SECRET=$(openssl rand -hex 32)"
        echo "LANGFUSE_POSTGRES_PASSWORD=$(openssl rand -hex 16)"
        echo "LANGFUSE_CLICKHOUSE_PASSWORD=$(openssl rand -hex 16)"
        echo "LANGFUSE_REDIS_PASSWORD=$(openssl rand -hex 16)"
        echo "LANGFUSE_INIT_PROJECT_SECRET_KEY=sk-lf-$(openssl rand -hex 32)"
        echo "LANGFUSE_INIT_USER_PASSWORD=$(openssl rand -base64 12 | tr -d '=+/')"
        echo ""
        ;;

    setup)
        check_instance
        echo -e "${GREEN}Setting up Langfuse on $PUBLIC_IP...${NC}"

        # Check if .env exists locally
        if [ ! -f "$LANGFUSE_DIR/.env" ]; then
            echo -e "${RED}Error: $LANGFUSE_DIR/.env not found${NC}"
            echo ""
            echo "1. Copy .env.example to .env:"
            echo "   cp $LANGFUSE_DIR/.env.example $LANGFUSE_DIR/.env"
            echo ""
            echo "2. Generate secrets:"
            echo "   $0 generate-secrets"
            echo ""
            echo "3. Fill in the .env file with generated secrets"
            echo ""
            echo "4. Run setup again:"
            echo "   $0 setup"
            exit 1
        fi

        # Create remote directory
        $SSH_CMD "mkdir -p $REMOTE_LANGFUSE_DIR"

        # Sync langfuse files
        echo "Syncing Langfuse configuration..."
        rsync -avz --progress \
            -e "$RSYNC_SSH" \
            "$LANGFUSE_DIR/docker-compose.yml" \
            "$LANGFUSE_DIR/.env" \
            "ec2-user@$PUBLIC_IP:$REMOTE_LANGFUSE_DIR/"

        # Create MinIO bucket for Langfuse
        echo "Creating MinIO bucket for Langfuse..."
        $SSH_CMD "docker exec minio mc mb local/langfuse --ignore-existing 2>/dev/null || true"

        # Copy nginx config
        echo "Setting up nginx proxy..."
        rsync -avz --progress \
            -e "$RSYNC_SSH" \
            "$LANGFUSE_DIR/nginx.conf" \
            "ec2-user@$PUBLIC_IP:/tmp/langfuse.nginx.conf"

        $SSH_CMD "sudo cp /tmp/langfuse.nginx.conf /etc/nginx/conf.d/langfuse.conf"

        # Test nginx config
        echo "Testing nginx configuration..."
        $SSH_CMD "sudo nginx -t"

        echo ""
        echo -e "${GREEN}Setup complete!${NC}"
        echo ""
        echo "Next steps:"
        echo "1. Add DNS record: langfuse.convo-infra.dev.clinicamind.com -> $PUBLIC_IP"
        echo "2. Get SSL certificate (if not using wildcard):"
        echo "   ssh ec2-user@$PUBLIC_IP"
        echo "   sudo certbot certonly --nginx -d langfuse.convo-infra.dev.clinicamind.com"
        echo "3. Start Langfuse:"
        echo "   $0 start"
        ;;

    start)
        check_instance
        echo -e "${GREEN}Starting Langfuse on $PUBLIC_IP...${NC}"

        $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose up -d"

        echo ""
        echo "Waiting for services to be healthy..."
        sleep 10

        # Reload nginx
        $SSH_CMD "sudo systemctl reload nginx"

        echo ""
        echo -e "${GREEN}Langfuse started!${NC}"
        echo ""
        echo "Access Langfuse at: https://langfuse.convo-infra.dev.clinicamind.com"
        echo ""
        echo "View logs with: $0 logs"
        ;;

    stop)
        check_instance
        echo -e "${YELLOW}Stopping Langfuse on $PUBLIC_IP...${NC}"
        $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose down"
        echo -e "${GREEN}Langfuse stopped.${NC}"
        ;;

    restart)
        check_instance
        echo -e "${YELLOW}Restarting Langfuse on $PUBLIC_IP...${NC}"
        $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose restart"
        echo -e "${GREEN}Langfuse restarted.${NC}"
        ;;

    logs)
        check_instance
        SERVICE="${2:-}"
        if [ -n "$SERVICE" ]; then
            $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose logs -f $SERVICE"
        else
            $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose logs -f"
        fi
        ;;

    status)
        check_instance
        echo -e "${GREEN}Langfuse status on $PUBLIC_IP:${NC}"
        echo ""
        $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose ps"
        echo ""

        # Check if web is healthy
        echo "Checking Langfuse health..."
        HEALTH=$($SSH_CMD "curl -s http://localhost:3100/api/public/health" 2>/dev/null || echo "unreachable")
        if [ "$HEALTH" == "unreachable" ]; then
            echo -e "${RED}Langfuse web is not responding${NC}"
        else
            echo -e "${GREEN}Langfuse web is healthy${NC}"
            echo "Response: $HEALTH"
        fi
        ;;

    pull)
        check_instance
        echo -e "${GREEN}Pulling latest Langfuse images...${NC}"
        $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose pull"
        echo ""
        echo "Images updated. Run '$0 restart' to apply."
        ;;

    destroy)
        check_instance
        echo -e "${RED}WARNING: This will delete all Langfuse data!${NC}"
        read -p "Type 'yes' to confirm: " confirm
        if [ "$confirm" == "yes" ]; then
            echo "Stopping and removing Langfuse..."
            $SSH_CMD "cd $REMOTE_LANGFUSE_DIR && docker compose down -v"
            $SSH_CMD "rm -rf $REMOTE_LANGFUSE_DIR"
            $SSH_CMD "sudo rm -f /etc/nginx/conf.d/langfuse.conf && sudo systemctl reload nginx"
            echo -e "${GREEN}Langfuse removed.${NC}"
        else
            echo "Aborted."
        fi
        ;;

    *)
        echo "Langfuse Deployment Script"
        echo ""
        echo "Usage: $0 [command]"
        echo ""
        echo "Commands:"
        echo "  generate-secrets  Generate random secrets for .env file"
        echo "  setup             Initial setup (sync files, create bucket, configure nginx)"
        echo "  start             Start Langfuse containers"
        echo "  stop              Stop Langfuse containers"
        echo "  restart           Restart Langfuse containers"
        echo "  logs [service]    View logs (optionally for specific service)"
        echo "  status            Show container status and health"
        echo "  pull              Pull latest Langfuse images"
        echo "  destroy           Remove Langfuse completely (WARNING: deletes data)"
        echo ""
        if [ -n "$PUBLIC_IP" ] && [ "$PUBLIC_IP" != "None" ]; then
            echo "Instance: $INSTANCE_NAME ($PUBLIC_IP)"
            echo "Langfuse URL: https://langfuse.convo-infra.dev.clinicamind.com"
        fi
        ;;
esac

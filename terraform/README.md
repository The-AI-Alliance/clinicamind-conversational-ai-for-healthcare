# Terraform Infrastructure for ClinicaMind Conversational Voice Agent

This directory contains Terraform configurations for deploying the conversational voice infrastructure to AWS.

## Architecture

The infrastructure includes:

- **VPC** with public subnets across availability zones
- **EC2 Instance** running the LiveKit voice agent with PM2
- **Docker Compose** for local LiveKit server and Redis
- **SSM Parameter Store** for secure API key storage
- **S3 Bucket** for call recordings (encrypted, versioned)
- **Security Groups** with restrictive access rules

## Prerequisites

1. [Terraform](https://www.terraform.io/downloads.html) >= 1.0.0
2. [AWS CLI](https://aws.amazon.com/cli/) configured with credentials
3. An EC2 key pair for SSH access
4. API keys for: Deepgram, Cartesia, Groq

## Quick Start

1. **Copy the example variables file:**
   ```bash
   cp terraform.tfvars.example terraform.tfvars
   ```

2. **Edit terraform.tfvars with your values:**
   - Set your SSH IP address in `ssh_allowed_cidrs`
   - Set your EC2 key pair name
   - Add your API keys

3. **Initialize Terraform:**
   ```bash
   terraform init
   ```

4. **Review the plan:**
   ```bash
   terraform plan
   ```

5. **Apply the configuration:**
   ```bash
   terraform apply
   ```

6. **Deploy the application code:**
   After infrastructure is created, deploy the agent:
   ```bash
   # From the project root
   export EC2_IP=$(terraform -chdir=terraform output -raw agent_public_ip)
   ./scripts/deploy-agent-to-ec2.sh $EC2_IP
   ```

## Security Considerations

- **SSH Access**: Restricted to specified CIDR blocks only
- **API Keys**: Stored in SSM Parameter Store with encryption
- **S3**: Server-side encryption, versioning, no public access
- **Security Groups**: Principle of least privilege

### Restricting SSH Access

Update `ssh_allowed_cidrs` in your `terraform.tfvars`:
```hcl
ssh_allowed_cidrs = ["YOUR_OFFICE_IP/32"]
```

## Outputs

After applying, you'll see:

- `agent_public_ip`: The Elastic IP for the agent
- `ssh_command`: Command to SSH into the instance
- `agent_logs_command`: Command to view agent logs

## Updating API Keys

API keys are stored in SSM Parameter Store. To update:

```bash
aws ssm put-parameter \
  --name "/conversational-infra/deepgram-api-key" \
  --value "new-api-key" \
  --type SecureString \
  --overwrite
```

Then restart the agent:
```bash
ssh -i <key.pem> ec2-user@<IP> '/home/ec2-user/fetch-env.sh && pm2 restart livekit-agent'
```

## Cleanup

To destroy all resources:

```bash
terraform destroy
```

## Cost Estimation

Approximate monthly costs (us-east-1):
- EC2 t3.medium: ~$30
- Elastic IP: ~$4
- S3: ~$0.023/GB stored
- SSM Parameter Store: Free tier (standard parameters)

Total: ~$35-40/month + S3 storage

## Troubleshooting

### Agent not connecting to LiveKit

1. Check LiveKit is running:
   ```bash
   docker-compose ps
   ```

2. Check agent logs:
   ```bash
   pm2 logs livekit-agent
   ```

### SSM parameter access issues

Ensure the IAM role has SSM permissions:
```bash
aws ssm get-parameter --name "/conversational-infra/deepgram-api-key" --with-decryption
```

### Redis connection issues

Check Redis is running:
```bash
docker-compose exec redis redis-cli ping
```

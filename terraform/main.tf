# ClinicaMind Conversational Infrastructure
# Terraform configuration for AWS deployment

terraform {
  required_version = ">= 1.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Uncomment to use S3 backend for state storage
  # backend "s3" {
  #   bucket         = "clinicamind-terraform-state"
  #   key            = "conversational-infra/terraform.tfstate"
  #   region         = "us-east-1"
  #   encrypt        = true
  #   dynamodb_table = "terraform-state-lock"
  # }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "conversational-infra"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

# Data sources
data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_ami" "amazon_linux_2023" {
  most_recent = true
  owners      = ["amazon"]

  filter {
    name   = "name"
    values = ["al2023-ami-*-kernel-*-x86_64"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

# VPC Configuration
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = {
    Name = "${var.project_name}-vpc"
  }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${var.project_name}-igw"
  }
}

resource "aws_subnet" "public" {
  count                   = length(var.public_subnet_cidrs)
  vpc_id                  = aws_vpc.main.id
  cidr_block              = var.public_subnet_cidrs[count.index]
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = true

  tags = {
    Name = "${var.project_name}-public-${count.index + 1}"
  }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = {
    Name = "${var.project_name}-public-rt"
  }
}

resource "aws_route_table_association" "public" {
  count          = length(aws_subnet.public)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

# Security Groups
resource "aws_security_group" "livekit_agent" {
  name        = "${var.project_name}-agent-sg"
  description = "Security group for LiveKit voice agent"
  vpc_id      = aws_vpc.main.id

  # SSH access - restricted to specific IPs
  ingress {
    description = "SSH from allowed IPs"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = var.ssh_allowed_cidrs
  }

  # LiveKit Agent port
  ingress {
    description = "LiveKit Agent"
    from_port   = 8081
    to_port     = 8081
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Prometheus metrics (internal only)
  ingress {
    description = "Prometheus metrics"
    from_port   = 9090
    to_port     = 9090
    protocol    = "tcp"
    cidr_blocks = [var.vpc_cidr]
  }

  # Health check endpoint
  ingress {
    description = "Health check"
    from_port   = 3000
    to_port     = 3000
    protocol    = "tcp"
    cidr_blocks = [var.vpc_cidr]
  }

  # All outbound traffic
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-agent-sg"
  }
}

resource "aws_security_group" "livekit_server" {
  name        = "${var.project_name}-livekit-sg"
  description = "Security group for LiveKit server"
  vpc_id      = aws_vpc.main.id

  # LiveKit WebSocket
  ingress {
    description = "LiveKit WebSocket"
    from_port   = 7880
    to_port     = 7880
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # LiveKit RTC (WebRTC)
  ingress {
    description = "LiveKit RTC TCP"
    from_port   = 7881
    to_port     = 7881
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # LiveKit SIP
  ingress {
    description = "SIP UDP"
    from_port   = 5060
    to_port     = 5060
    protocol    = "udp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # RTP media ports
  ingress {
    description = "RTP UDP range"
    from_port   = 10000
    to_port     = 20000
    protocol    = "udp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # All outbound traffic
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-livekit-sg"
  }
}

resource "aws_security_group" "redis" {
  name        = "${var.project_name}-redis-sg"
  description = "Security group for Redis"
  vpc_id      = aws_vpc.main.id

  ingress {
    description     = "Redis from agent"
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = [aws_security_group.livekit_agent.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-redis-sg"
  }
}

# IAM Role for EC2 instances
resource "aws_iam_role" "livekit_agent" {
  name = "${var.project_name}-agent-role"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "ec2.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "ssm_access" {
  name = "${var.project_name}-ssm-access"
  role = aws_iam_role.livekit_agent.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ssm:GetParameter",
          "ssm:GetParameters",
          "ssm:GetParametersByPath"
        ]
        Resource = "arn:aws:ssm:${var.aws_region}:*:parameter/${var.project_name}/*"
      },
      {
        Effect = "Allow"
        Action = [
          "kms:Decrypt"
        ]
        Resource = "*"
        Condition = {
          StringEquals = {
            "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com"
          }
        }
      }
    ]
  })
}

resource "aws_iam_role_policy" "s3_access" {
  name = "${var.project_name}-s3-access"
  role = aws_iam_role.livekit_agent.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:GetObject",
          "s3:ListBucket"
        ]
        Resource = [
          "arn:aws:s3:::${var.recordings_bucket}",
          "arn:aws:s3:::${var.recordings_bucket}/*"
        ]
      }
    ]
  })
}

resource "aws_iam_instance_profile" "livekit_agent" {
  name = "${var.project_name}-agent-profile"
  role = aws_iam_role.livekit_agent.name
}

# SSM Parameters for API keys
resource "aws_ssm_parameter" "deepgram_api_key" {
  name        = "/${var.project_name}/deepgram-api-key"
  description = "Deepgram API key for STT"
  type        = "SecureString"
  value       = var.deepgram_api_key

  tags = {
    Name = "${var.project_name}-deepgram-key"
  }
}

resource "aws_ssm_parameter" "cartesia_api_key" {
  name        = "/${var.project_name}/cartesia-api-key"
  description = "Cartesia API key for TTS"
  type        = "SecureString"
  value       = var.cartesia_api_key

  tags = {
    Name = "${var.project_name}-cartesia-key"
  }
}

resource "aws_ssm_parameter" "groq_api_key" {
  name        = "/${var.project_name}/groq-api-key"
  description = "Groq API key for LLM"
  type        = "SecureString"
  value       = var.groq_api_key

  tags = {
    Name = "${var.project_name}-groq-key"
  }
}

resource "aws_ssm_parameter" "livekit_api_key" {
  name        = "/${var.project_name}/livekit-api-key"
  description = "LiveKit API key"
  type        = "SecureString"
  value       = var.livekit_api_key

  tags = {
    Name = "${var.project_name}-livekit-key"
  }
}

resource "aws_ssm_parameter" "livekit_api_secret" {
  name        = "/${var.project_name}/livekit-api-secret"
  description = "LiveKit API secret"
  type        = "SecureString"
  value       = var.livekit_api_secret

  tags = {
    Name = "${var.project_name}-livekit-secret"
  }
}

# EC2 Instance for LiveKit Agent
resource "aws_instance" "livekit_agent" {
  ami                    = data.aws_ami.amazon_linux_2023.id
  instance_type          = var.agent_instance_type
  key_name               = var.key_pair_name
  iam_instance_profile   = aws_iam_instance_profile.livekit_agent.name
  subnet_id              = aws_subnet.public[0].id
  vpc_security_group_ids = [
    aws_security_group.livekit_agent.id,
    aws_security_group.livekit_server.id,
    aws_security_group.redis.id
  ]

  root_block_device {
    volume_size = 30
    volume_type = "gp3"
    encrypted   = true
  }

  user_data = base64encode(templatefile("${path.module}/user-data.sh", {
    project_name       = var.project_name
    aws_region         = var.aws_region
    livekit_url        = var.livekit_url
    cartesia_voice_id  = var.cartesia_voice_id
    livekit_sip_trunk_id = var.livekit_sip_trunk_id
    livekit_sip_dispatch_rule_id = var.livekit_sip_dispatch_rule_id
  }))

  tags = {
    Name = "${var.project_name}-agent"
  }
}

# Elastic IP for stable public address
resource "aws_eip" "livekit_agent" {
  instance = aws_instance.livekit_agent.id
  domain   = "vpc"

  tags = {
    Name = "${var.project_name}-agent-eip"
  }
}

# S3 bucket for recordings
resource "aws_s3_bucket" "recordings" {
  bucket = var.recordings_bucket

  tags = {
    Name = "${var.project_name}-recordings"
  }
}

resource "aws_s3_bucket_versioning" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "recordings" {
  bucket = aws_s3_bucket.recordings.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

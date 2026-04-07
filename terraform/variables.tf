# Variables for ClinicaMind Conversational Infrastructure

variable "project_name" {
  description = "Name of the project, used for resource naming"
  type        = string
  default     = "conversational-infra"
}

variable "environment" {
  description = "Environment (development, staging, production)"
  type        = string
  default     = "development"
}

variable "aws_region" {
  description = "AWS region for resources"
  type        = string
  default     = "us-east-1"
}

# VPC Configuration
variable "vpc_cidr" {
  description = "CIDR block for VPC"
  type        = string
  default     = "10.0.0.0/16"
}

variable "public_subnet_cidrs" {
  description = "CIDR blocks for public subnets"
  type        = list(string)
  default     = ["10.0.1.0/24", "10.0.2.0/24"]
}

# Security
variable "ssh_allowed_cidrs" {
  description = "CIDR blocks allowed for SSH access"
  type        = list(string)
  default     = []  # Empty by default - must be specified

  validation {
    condition     = length(var.ssh_allowed_cidrs) > 0
    error_message = "You must specify at least one CIDR block for SSH access."
  }
}

variable "key_pair_name" {
  description = "Name of the EC2 key pair for SSH access"
  type        = string
}

# EC2 Configuration
variable "agent_instance_type" {
  description = "Instance type for the voice agent"
  type        = string
  default     = "t3.medium"
}

# API Keys (sensitive)
variable "deepgram_api_key" {
  description = "Deepgram API key for STT"
  type        = string
  sensitive   = true
}

variable "cartesia_api_key" {
  description = "Cartesia API key for TTS"
  type        = string
  sensitive   = true
}

variable "groq_api_key" {
  description = "Groq API key for LLM"
  type        = string
  sensitive   = true
}

variable "livekit_api_key" {
  description = "LiveKit API key"
  type        = string
  sensitive   = true
}

variable "livekit_api_secret" {
  description = "LiveKit API secret"
  type        = string
  sensitive   = true
}

# LiveKit Configuration
variable "livekit_url" {
  description = "LiveKit server URL (ws://localhost:7880 for local)"
  type        = string
  default     = "ws://localhost:7880"
}

variable "cartesia_voice_id" {
  description = "Cartesia voice ID for TTS"
  type        = string
  default     = "f9836c6e-a0bd-460e-9d3c-f7299fa60f94"
}

variable "livekit_sip_trunk_id" {
  description = "LiveKit SIP trunk ID"
  type        = string
  default     = ""
}

variable "livekit_sip_dispatch_rule_id" {
  description = "LiveKit SIP dispatch rule ID"
  type        = string
  default     = ""
}

# S3 Configuration
variable "recordings_bucket" {
  description = "S3 bucket name for call recordings"
  type        = string
  default     = "clinicamind-voice-recordings"
}

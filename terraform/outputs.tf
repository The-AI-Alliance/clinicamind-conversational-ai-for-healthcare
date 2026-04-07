# Outputs for ClinicaMind Conversational Infrastructure

output "vpc_id" {
  description = "ID of the VPC"
  value       = aws_vpc.main.id
}

output "public_subnet_ids" {
  description = "IDs of public subnets"
  value       = aws_subnet.public[*].id
}

output "agent_instance_id" {
  description = "ID of the voice agent EC2 instance"
  value       = aws_instance.livekit_agent.id
}

output "agent_public_ip" {
  description = "Public IP of the voice agent (Elastic IP)"
  value       = aws_eip.livekit_agent.public_ip
}

output "agent_private_ip" {
  description = "Private IP of the voice agent"
  value       = aws_instance.livekit_agent.private_ip
}

output "recordings_bucket" {
  description = "S3 bucket for call recordings"
  value       = aws_s3_bucket.recordings.bucket
}

output "recordings_bucket_arn" {
  description = "ARN of the recordings S3 bucket"
  value       = aws_s3_bucket.recordings.arn
}

output "ssm_parameter_paths" {
  description = "SSM parameter paths for API keys"
  value = {
    deepgram_api_key   = aws_ssm_parameter.deepgram_api_key.name
    cartesia_api_key   = aws_ssm_parameter.cartesia_api_key.name
    groq_api_key       = aws_ssm_parameter.groq_api_key.name
    livekit_api_key    = aws_ssm_parameter.livekit_api_key.name
    livekit_api_secret = aws_ssm_parameter.livekit_api_secret.name
  }
}

output "security_group_ids" {
  description = "Security group IDs"
  value = {
    agent   = aws_security_group.livekit_agent.id
    livekit = aws_security_group.livekit_server.id
    redis   = aws_security_group.redis.id
  }
}

output "ssh_command" {
  description = "SSH command to connect to the agent instance"
  value       = "ssh -i <your-key.pem> ec2-user@${aws_eip.livekit_agent.public_ip}"
}

output "agent_logs_command" {
  description = "Command to view agent logs"
  value       = "ssh -i <your-key.pem> ec2-user@${aws_eip.livekit_agent.public_ip} 'pm2 logs livekit-agent'"
}

#!/bin/bash
# Create a properly locked-down security group for LiveKit SIP

set -e

# Configuration
SG_NAME="livekit-sip-production"
SG_DESC="LiveKit SIP production security group with Twilio restrictions"
VPC_ID="vpc-056f6b76d33b5b241"
MY_IP="12.94.170.82/32"

# Twilio SIP signaling IPs
TWILIO_SIP_ASHBURN="54.172.60.0/30"
TWILIO_SIP_OREGON="54.244.51.0/30"
TWILIO_SIP_DUBLIN="54.171.127.192/30"
TWILIO_SIP_FRANKFURT="35.156.191.128/30"

# Twilio RTP media IP range
TWILIO_MEDIA="168.86.128.0/18"

echo "Creating security group: $SG_NAME"

# Create the security group
SG_ID=$(aws ec2 create-security-group \
  --group-name "$SG_NAME" \
  --description "$SG_DESC" \
  --vpc-id "$VPC_ID" \
  --query 'GroupId' \
  --output text)

echo "Created security group: $SG_ID"

# Function to add inbound rule
add_rule() {
  local proto=$1
  local port=$2
  local cidr=$3
  local desc=$4

  if [[ "$port" == *"-"* ]]; then
    # Port range
    aws ec2 authorize-security-group-ingress \
      --group-id "$SG_ID" \
      --protocol "$proto" \
      --port "$port" \
      --cidr "$cidr" \
      --tag-specifications "ResourceType=security-group-rule,Tags=[{Key=Name,Value=\"$desc\"}]" 2>/dev/null || \
    aws ec2 authorize-security-group-ingress \
      --group-id "$SG_ID" \
      --protocol "$proto" \
      --port "$port" \
      --cidr "$cidr"
  else
    aws ec2 authorize-security-group-ingress \
      --group-id "$SG_ID" \
      --protocol "$proto" \
      --port "$port" \
      --cidr "$cidr" \
      --tag-specifications "ResourceType=security-group-rule,Tags=[{Key=Name,Value=\"$desc\"}]" 2>/dev/null || \
    aws ec2 authorize-security-group-ingress \
      --group-id "$SG_ID" \
      --protocol "$proto" \
      --port "$port" \
      --cidr "$cidr"
  fi
  echo "  Added: $proto $port from $cidr ($desc)"
}

echo ""
echo "Adding SSH access (restricted to your IP)..."
add_rule "tcp" "22" "$MY_IP" "SSH - Admin"

echo ""
echo "Adding Twilio SIP signaling rules (TCP/UDP 5060)..."
for cidr in "$TWILIO_SIP_ASHBURN" "$TWILIO_SIP_OREGON" "$TWILIO_SIP_DUBLIN" "$TWILIO_SIP_FRANKFURT"; do
  add_rule "tcp" "5060" "$cidr" "Twilio SIP TCP"
  add_rule "udp" "5060" "$cidr" "Twilio SIP UDP"
done

echo ""
echo "Adding Twilio RTP media rules (UDP 10000-60000)..."
add_rule "udp" "10000-60000" "$TWILIO_MEDIA" "Twilio RTP Media"

echo ""
echo "Adding LiveKit WebRTC rules (public for browser clients)..."
add_rule "tcp" "7880" "0.0.0.0/0" "LiveKit API"
add_rule "tcp" "7881" "0.0.0.0/0" "LiveKit WebSocket"
add_rule "udp" "3478" "0.0.0.0/0" "STUN"
add_rule "tcp" "5349" "0.0.0.0/0" "TURN TLS"
add_rule "udp" "50000-60000" "0.0.0.0/0" "LiveKit WebRTC UDP"

echo ""
echo "========================================"
echo "Security Group Created: $SG_ID"
echo "Name: $SG_NAME"
echo "========================================"
echo ""
echo "Next steps:"
echo "1. Go to EC2 Console -> Instances -> Select your instance"
echo "2. Actions -> Security -> Change security groups"
echo "3. Remove: conversational-dev-sg"
echo "4. Add: $SG_NAME ($SG_ID)"
echo "5. Save"
echo ""
echo "Or run:"
echo "aws ec2 modify-instance-attribute --instance-id <INSTANCE_ID> --groups $SG_ID"

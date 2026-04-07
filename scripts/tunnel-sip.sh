#!/bin/bash
# Tunnel LiveKit SIP port for local development
#
# This creates an ngrok TCP tunnel to expose the LiveKit SIP port
# Required for Twilio SIP integration when running locally
#
# Usage: ./scripts/tunnel-sip.sh
#
# Note: ngrok TCP tunnels require a paid plan

echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║           LiveKit SIP Tunnel for Local Development                ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Check if ngrok is installed
if ! command -v ngrok &> /dev/null; then
    echo "❌ ngrok is not installed."
    echo ""
    echo "Install ngrok:"
    echo "  brew install ngrok  (macOS)"
    echo "  or download from https://ngrok.com/download"
    echo ""
    exit 1
fi

# Check ngrok auth
if ! ngrok config check &> /dev/null; then
    echo "❌ ngrok is not configured."
    echo ""
    echo "Run: ngrok config add-authtoken YOUR_TOKEN"
    echo "Get your token at: https://dashboard.ngrok.com/get-started/your-authtoken"
    echo ""
    exit 1
fi

echo "Starting TCP tunnel for LiveKit SIP (port 5061)..."
echo ""
echo "Note: TCP tunnels require ngrok paid plan."
echo "For free alternative, deploy to a server with public IP."
echo ""
echo "Once tunnel is running, use the TCP address in setup-sip.ts"
echo "Example: 0.tcp.ngrok.io:12345"
echo ""

# Start the tunnel
ngrok tcp 5061

#!/bin/bash
cd "$(dirname "$0")"

# Load env
set -a
source .env 2>/dev/null
set +a

echo "=== WhatsApp + Opencode Service ==="
echo "Phone: $WA_PHONE"
echo "Port: $PORT"
echo "Opencode: $OPENCODE_PATH"
echo ""

# Check opencode
if ! command -v "$OPENCODE_PATH" &>/dev/null; then
  echo "ERROR: opencode not found at $OPENCODE_PATH"
  echo "Run: which opencode"
  echo "Then update OPENCODE_PATH in .env"
  exit 1
fi

# Start
exec node server.js

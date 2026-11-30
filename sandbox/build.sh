#!/usr/bin/env bash
# Build the image agents' commands run in. The backend uses it automatically once it exists.
set -euo pipefail
cd "$(dirname "$0")"
docker build -t ai-org-sandbox:latest .

#!/usr/bin/env bash
# Start the backend + built dashboard (port 8010) and, if present, the dashboard dev server (port 5180).
# Usage: ./dev.sh            real models (needs at least one provider key in backend/.env)
#        ./dev.sh scripted   keyless demo with the scripted stand-in model
set -euo pipefail
cd "$(dirname "$0")"
MODE="${1:-claude}"
if [ ! -d backend/.venv ]; then
  python3 -m venv backend/.venv
  backend/.venv/bin/pip install -q -r backend/requirements.txt
fi
# In the scripted demo each step takes a couple of seconds so you can watch the team work (/live).
DELAY=0; [ "$MODE" = "scripted" ] && DELAY="${SCRIPTED_DELAY_S:-2.5}"
(cd backend && LLM_MODE="$MODE" SCRIPTED_DELAY_S="$DELAY" .venv/bin/uvicorn app.main:app --port 8010) &
BACK=$!
trap 'kill $BACK 2>/dev/null' EXIT
if [ -f frontend/package.json ]; then
  [ -d frontend/node_modules ] || (cd frontend && npm install)
  (cd frontend && ORG_API_TARGET=http://localhost:8010 npm run dev)
else
  wait $BACK
fi

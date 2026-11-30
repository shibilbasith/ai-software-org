# Isolated runtime for commands the agents run (tests, scripts).
# Matches what the agents are told is available: Python 3.10 + fastapi/uvicorn/pydantic/httpx/pytest, Node 22.
FROM python:3.10-slim
RUN pip install --no-cache-dir fastapi uvicorn pydantic httpx pytest \
 && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates gnupg \
 && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && apt-get purge -y curl gnupg && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace

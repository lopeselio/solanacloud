# Enclave image for the gateway. Phase 2 makes this build reproducible
# (pinned digests, SOURCE_DATE_EPOCH, locked deps). The resulting measurement
# is what the admin approves onchain via `approve_measurement`.
# TODO(phase 2): pin by digest, e.g. python:3.14-slim@sha256:...
FROM python:3.14-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY ai_cloud_server ./ai_cloud_server
RUN uv sync --frozen --no-dev

EXPOSE 8000
CMD ["uv", "run", "--no-sync", "uvicorn", "ai_cloud_server.app:app", "--host", "0.0.0.0", "--port", "8000"]

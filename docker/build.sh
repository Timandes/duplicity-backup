#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node docker/prepare.mjs
docker build --platform linux/amd64 -f docker/Dockerfile "$@" .

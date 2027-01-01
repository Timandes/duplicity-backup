#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm --init --shm-size=256m duplicity-backup:test npm test -- --test-concurrency=1
docker run --rm --init duplicity-backup:test python3 -m unittest discover -s tests -v
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-engine.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-config.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-rclone.mjs
docker run --rm --init duplicity-backup:test node docker/check-retention.mjs
docker run --rm --init duplicity-backup:test node scripts/check-real-directory-browser.mjs
bash docker/check-protocols.sh
bash docker/check-runtime.sh

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm --init --shm-size=256m duplicity-backup:test npm test -- --test-concurrency=1
docker run --rm --init duplicity-backup:test python3 -m unittest discover -s tests -v
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-engine.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-config.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-direct-legacy.mjs
docker run --rm --init --tmpfs /limited:size=16m,uid=1000,gid=1000,mode=700 --env DB_DIRECT_WORK_ROOT=/limited --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-direct-execution.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-direct-remote.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-rclone.mjs
docker run --rm --init duplicity-backup:test node docker/check-retention.mjs
docker run --rm --init duplicity-backup:test node scripts/check-real-directory-browser.mjs
docker run --rm --init --env DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-direct-openwrt.mjs
bash docker/check-protocols.sh
bash docker/check-runtime.sh

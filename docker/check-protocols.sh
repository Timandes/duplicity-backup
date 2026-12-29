#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
task_name="db-network-${RANDOM}-$$"
image="$(node -e 'console.log(JSON.parse(require("fs").readFileSync("docker/samba-test.lock.json")).image)')"
if ! docker image inspect duplicity-backup:samba-test >/dev/null 2>&1; then docker pull --platform linux/amd64 "$image"; docker tag "$image" duplicity-backup:samba-test; fi
cleanup(){ docker rm -f "$task_name-smb" >/dev/null 2>&1 || true; docker network rm "$task_name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$task_name" >/dev/null
docker run -d --rm --name "$task_name-smb" --network "$task_name" --network-alias samba -e NAME=data -e USER=fixture -e PASS=fixture-pass duplicity-backup:samba-test >/dev/null
docker run --rm --init --network "$task_name" -e DB_SMB_HOST=samba duplicity-backup:test node docker/check-protocols.mjs

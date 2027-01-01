#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
task_name="db-independent-${RANDOM}-$$"
cleanup(){ status=$?; if [ "$status" -ne 0 ]; then docker logs "$task_name" >&2 || true; docker inspect "$task_name" --format '{{.State.ExitCode}} {{.State.OOMKilled}}' >&2 || true; fi; docker rm -f "$task_name" >/dev/null 2>&1 || true; for suffix in data source restore repository; do docker volume rm "$task_name-$suffix" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT
for suffix in data source restore repository; do docker volume create "$task_name-$suffix" >/dev/null; done
docker run --rm --user 0 -v "$task_name-data:/fixtures/data" -v "$task_name-source:/fixtures/source" -v "$task_name-restore:/fixtures/restore" -v "$task_name-repository:/fixtures/repository" duplicity-backup:test node --input-type=module -e '
import fs from "node:fs/promises";for(const name of ["data","source","restore","repository"]){await fs.chown("/fixtures/"+name,1026,100);await fs.chmod("/fixtures/"+name,name==="data"?0o700:0o755);}await fs.writeFile("/fixtures/source/fixture.txt","container persistence fixture");'
start(){ docker run -d --name "$task_name" --user 1026:100 --mount "type=volume,source=$task_name-data,target=/data,volume-nocopy" --mount "type=volume,source=$task_name-source,target=/shares/source,volume-nocopy,readonly" --mount "type=volume,source=$task_name-restore,target=/shares/restore,volume-nocopy" --mount "type=volume,source=$task_name-repository,target=/shares/repository,volume-nocopy" duplicity-backup:local >/dev/null; }
start
docker exec -i "$task_name" node --input-type=module < scripts/check-payload.mjs
docker exec -i "$task_name" node --input-type=module < docker/runtime-acceptance.mjs
docker stop -t 45 "$task_name" >/dev/null
docker rm "$task_name" >/dev/null
start
docker exec -i "$task_name" node --input-type=module - --recreated < docker/runtime-acceptance.mjs

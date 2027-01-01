# Source Processor Target Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Implement the agreed clean-break Source → Processor → Target model, independent encrypted configuration export/import, and the current-project UI without legacy-format support.

**Architecture:** Task binds ordered Task.ext.sources, one reusable Processor and one Target. Store resolves/fixes deep generations and execution snapshots; the shared scheduler invokes the source/processor/target runner. Duplicity remains one managed engine operation, with non-Duplicity processors producing independent files and file targets publishing those files.

**Tech Stack:** Node.js 22.13+ ESM, SQLite, React/Vite, existing Duplicity 3.2.2 and rclone 1.76.1, node:crypto and node:zlib.

**Spec:** docs/superpowers/specs/2026-12-31-source-processor-target-model-design.md

## Global Constraints

- No schema 1/2 conversion, legacy Task.shareId/source/options/config parsing, old Target entity shape, dual writes, or legacy rclone-target migration. Unsupported data is rejected, never automatically deleted.
- Source/Processor/Target use id/name/type/revision/ext. Task.ext.sources and Processor.ext.nodes are ordered JSON arrays; no TaskSource or ProcessorStep entity/table.
- All existing current-main transport authentication, rclone editing/import/testing/browsing/discovery, process termination, directory authorization, repository exclusion and no-overwrite restore protections remain.
- Independent configuration packages contain complete task/target/source/processor/generation data, needed private credentials and rclone definitions; no cache, lock, active process, or user-file contents.
- UI uses the existing React shell, task table, overview/run tabs, side Panel, schedule/execution controls and dirty-draft protection. The accepted prototype is a visual reference, not production code.
- Work only in feature/config-export-model. No deployment, remote data reset, shared branch push or merge is authorized. Conventional English commits; no Co-Authored-By.

## Review Focus

- Shared nested processors changed during execution: admitted jobs use a deep snapshot; future runs use a new content generation.
- Multi-source overlapping paths and changing authorization: reject conflicts/unsafe files without publishing partial or overwritten output.
- Wrong password, tampered header, truncated package and excessive decompression: import fails before replacing configuration.
- Source or Processor deletion with live references: reject deletion atomically, including references inside JSON chains and tasks.
- Import while scheduled/running work exists or a state switch fails: coordinate shutdown, preserve recoverable state, and keep imported schedules paused.

---

### Task 1: Canonical entity model and private store

**Files:** Modify backup-model.mjs, backup-store.mjs, backup-model.test.mjs, backup-store.test.mjs; Create test-fixtures/entities.mjs, backup-entity-store.test.mjs.

**Interfaces:** Produces parseSource(body), parseProcessor(body), parseTarget(body), parseTask(body), publicSource/publicProcessor/publicTarget; store CRUD for sources/processors/targets/tasks; resolve/list generations/runs/settings and exportPrivate()/importPrivate(snapshot). Source/Processor/Target payloads are canonical ext-only entities; existing engine transport DTO is an internal execution value, not a persistence format.

- [x] Write failing tests for ext-only CRUD, rejection of old fields/schema, ordered bindings, cyclic/nested/repeated chain references, deletion dependencies, secret masking, deep snapshots, metadata-only edits, and reopening new-format data.
- [x] Run `node --test backup-entity-store.test.mjs`; Expected: new-model assertions fail before implementation.
- [x] Implement fresh schema 3 with sources/processors/targets/tasks/generations/runs/settings and private credential handling. Remove old migrations and target synchronization assumptions. Keep service ownership/mode/inode checks.
- [x] Replace old-shape model/store tests with new-shape behavioral coverage; retain failure/security cases.
- [x] Run `node --test backup-model.test.mjs backup-store.test.mjs backup-entity-store.test.mjs`; Expected: pass. Commit `feat(model)!: introduce canonical source processor target entities`.

### Task 2: Sources, processor chains and encrypted package format

**Files:** Create backup-sources.mjs, backup-processors.mjs, backup-config-package.mjs and corresponding .test.mjs; Modify backup-files.mjs/backup-files.test.mjs as needed.

**Interfaces:** createSources({store,shares,rcloneConfig,fileOps}).read(bindings,ctx) → Data; createProcessors({store}).process(definition,input,ctx) → Data; encode/decode configuration package using fixed registered format. Data kinds files/blob/validated-config/repository-plan; ctx has runId/signal/deadlineAt/workspace/defer/report.

- [x] Write failing tests for source ordering/root mount, individual file reads, path collisions, chain order/type/cycle checks, no-secret public metadata, encrypted round trip, wrong password/tamper/truncation/size rejection.
- [x] Run the new tests; Expected: absent feature assertions fail.
- [x] Implement using existing anchored file safety for user inputs. Use gzip from node:zlib and authenticated encryption/key derivation from node:crypto; define a versioned bounded envelope and never accept algorithm parameters or executable processors from untrusted packages.
- [x] Run `node --test backup-sources.test.mjs backup-processors.test.mjs backup-config-package.test.mjs backup-files.test.mjs`; Expected: pass. Commit `feat(pipeline): add typed sources and configuration processors`.

### Task 3: Targets and direct file transport

**Files:** Create backup-targets.mjs, backup-file-transport.mjs and tests; Modify backup-engine.mjs and related tests.

**Interfaces:** createTargets({store,engine,shares,rcloneConfig,...}).write(target,data,ctx) → WriteReceipt; file target list/read/preview/clean scoped to owned artifact namespace; download target publishes a private artifact token; Duplicity target consumes one repository-plan. All native and rclone remote methods reuse managed CLI execution and identity verification.

- [x] Write failing tests for target capability mismatch, local no-overwrite publication, remote credential isolation, independent artifact paths, result uncertainty, cancellation/timeout and complete-file retention.
- [x] Run target tests; Expected: new write paths fail.
- [x] Implement directory, file, download, Duplicity and application-config target dispatch. Keep archive-chain and independent-file retention units separate.
- [x] Run `node --test backup-targets.test.mjs backup-file-transport.test.mjs backup-engine.test.mjs`; Expected: pass. Commit `feat(targets): publish independent artifacts and engine plans`.

### Task 4: Shared execution, gateway and configuration restore

**Files:** Modify backup-workflow.mjs, backup-automation.mjs, backup-gateway.mjs, backup-rclone.mjs; Create backup-config-restore.mjs and tests; Update workflow/automation/gateway/rclone integration tests.

**Interfaces:** workflow sources/processors CRUD and task execution use the canonical store. Existing submit/stop/schedule APIs keep their scheduling roles, not old entity payloads. Configuration export is an ordinary export-config task. Import preview/decode and apply are a maintenance operation available on a new installation, with coordinated jobs, state switch and paused imported schedules.

- [x] Write failing end-to-end tests for directory/multi-file Duplicity jobs, independent config export, deletion refs, frozen nested recipes, artifact download authorization, complete config import, invalid package failure and maintenance rollback.
- [x] Run focused tests; Expected: new model integration fails.
- [x] Replace old directory-specific task execution with the typed runner, extend allowed run kinds, remove direct legacy backup/restore task DTO paths and rclone legacy migration. Preserve new-main discovery/test/browse behavior.
- [x] Implement safe import staging and state replacement; only current-format packages are accepted. Do not overwrite an actively used SQLite file or resume imported schedules automatically.
- [x] Run workflow, automation, gateway, config-restore and rclone suites; Expected: pass. Commit `feat(workflow)!: execute canonical tasks and restore configuration`.

### Task 5: Current UI integration

**Files:** Modify src/backup-app.jsx, src/backup-panels.jsx, src/backup-ui.jsx, src/backup-workspaces.jsx, src/backup-api.mjs and CSS; Create focused source/processor/config UI modules.

**Interfaces:** Client reads/writes canonical ext payloads and public masked secrets. New task wizard is 来源 → 处理器 → 备份目标 → 确认. Settings offers 导出配置/导入配置. Source/Processor management uses existing tables, detail cards and Panel interactions.

- [x] Add failing browser/API-field checks for new entity fields, multi-source path editing, reusable chain order validation, import preview, current UI layout and dirty-draft guard.
- [x] Run the targeted check; Expected: new controls/contracts absent.
- [x] Implement against real APIs, remove demo state and old entity-option controls, preserve current-main Remote connection test/discovery/directory-picker UI.
- [x] Run `npm run build` and the focused browser check; Expected: pass. Commit `feat(ui)!: integrate source processor target task flows`.

### Task 6: Fixtures, packaging and real-engine acceptance

**Files:** Update remaining .test.mjs, scripts/check-*.mjs, docker/*acceptance*.mjs, docker/context.mjs, package/runtime lists and tests, README.md. Add a Linux real configuration export/import acceptance script and validation record.

**Interfaces:** All fixtures/builds/docs describe the single new format. Existing rclone/transport/security behaviors remain covered. No mock demo path ships as the working application.

- [x] Replace remaining old entity fixtures/calls with canonical setup helpers, keeping their behavioral assertions and adding references to the new equivalent paths.
- [x] Run `npm test`, `python3 -m unittest discover -s tests -v`, `npm run build`; Expected: no unexplained failures.
- [ ] Run available Linux/container checks for actual full→incremental→restore, multi-file full S3, directory SMB via rclone, authenticated independent config export, new-install import and new backup/old-new-point restore after import. If an external runtime is unavailable, retain runnable checks and report the exact limitation; never label unrun checks passed.
  - Blocked on Linux amd64. Docker is unreachable and the only Colima profile is stopped. See the [validation matrix](../../validation/2027-01-01-source-processor-target.md) for the runnable checks and unverified cases.
- [x] Search for remaining legacy schema migration/read paths and shipped demo fixtures; Expected: none outside historical docs.
- [x] Commit `test: validate clean-break task and configuration workflows`.

## Completion

Run one fresh whole-branch review and address important findings with regression tests. Report exact validation evidence and any environment limitations. Keep the feature branch unmerged/unpublished unless the user later authorizes those actions.

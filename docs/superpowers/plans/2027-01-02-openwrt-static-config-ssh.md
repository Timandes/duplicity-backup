# OpenWrt Static Configuration over SSH Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add independent OpenWrt DHCP static binding and DNS static hostname sources and restore targets using root SSH, replacing only the selected UCI category.

**Architecture:** A bounded UCI/data module represents native host/domain records and preserves unrelated raw configuration. A supervised Paramiko worker performs verified SSH reads and transactional remote publication. Existing sources, targets, generations and Duplicity recovery points carry the data; restore requires a one-use preflight confirmation.

**Tech Stack:** Node.js 22, React 19, existing Python 3.11/Paramiko runtime, OpenWrt ash/UCI/dnsmasq, node:test, unittest, Playwright, Docker.

**Spec:** `docs/superpowers/specs/2027-01-02-openwrt-static-config-ssh-design.md`

## Global Constraints

- Names: `OpenWrt DHCP静态绑定（SSH）` and `OpenWrt DNS静态解析（SSH）`; internal types `openwrt-dhcp-static` and `openwrt-dns-static`.
- SSH root only; port defaults to 22; password or private key and verified known_hosts required; credentials never appear in public definitions/history.
- DHCP = native `config host`; DNS = native `config domain`; preserve all other sections, comments and service roles.
- Each backup category is limited to 4 MiB and 10000 records; malformed/unknown data fails before remote writes.
- Restore replaces the complete selected category, including an explicitly confirmed empty category; manual only, retention all, no replace overlap.
- Use the existing project-local `feature/openwrt-static-config-ssh` worktree. English Conventional Commits without Co-Authored-By. No production router writes, push or merge.
- User instructed continuous execution; implement natively without an additional plan-approval stop.

## Review Focus

- A saved or historical SSH source exposes a private key through nested generation/public configuration fields: Task 3 tests all public projections.
- A blank DNS backup is mistaken for a failed read and clears a target without confirmation: Tasks 1/4/5 distinguish explicit empty records and require a consumed preflight token.
- Unrelated UCI syntax, multiline quoting or duplicate keys leads to collateral rewrite: Task 1 round-trip tests raw nonselected spans and rejects ambiguous syntax.
- An external write, alias endpoint or disconnect races a second category restore: Tasks 2/4 test remote locking, checked publication and uncertain receipts.
- A stopped dnsmasq starts during reload or recovery: Task 2 tests running/stopped/disabled behavior and conditional rollback.

## File Structure

- `backup-openwrt-model.mjs`: category names, SSH connection validation/redaction and category JSON validation.
- `backup-openwrt-uci.mjs`: lossless UCI parsing, category extraction/dependencies and replacement candidate generation.
- `backup-openwrt.mjs`: supervised worker transport and source/restore adapter with bounded private files.
- `packages/runtime/app/worker/openwrt_worker.py`: SSH-only worker and fixed remote read/transaction scripts; dispatch from `gui_worker.py` before duplicity imports.
- Existing model/store/capability/source/target/workflow/gateway modules: integrate persisted types, projections, preflight and execution.
- `src/backup-openwrt.jsx`: shared SSH fields and replacement preview; existing forms and app mount it.
- New focused tests and isolated Linux/browser acceptance scripts; packaging/readme updates travel with the functionality they validate.

### Task 1: Structured configuration and SSH definitions

**Files:** Create `backup-openwrt-model.mjs`, `backup-openwrt-uci.mjs`, `backup-openwrt-model.test.mjs`, `backup-openwrt-uci.test.mjs`.

**Interfaces:** Produces `isOpenWrt(type)`, `categoryFor(type)`, `parseConnection(value, previous?)`, `publicConnection(value)`, `parseOpenWrtPackage(bytes, type)`, `captureConfiguration(text, type, metadata?)`, `replaceConfiguration(text, package)`. Package includes version/category/records/dependencies; replacement returns candidate text and previous count.

- [x] Write failing node tests for required authentication/known_hosts, root/port, private-key newlines, public redaction, host/domain round trips, option/list and raw comment preservation, empty package, dependencies, named collisions, unknown syntax, duplicate JSON keys and 4 MiB/10000 limits.
- [x] Run `node --test backup-openwrt-model.test.mjs backup-openwrt-uci.test.mjs`. Expected: missing feature failures.
- [x] Implement the bounded schemas/parser and deterministic candidate generation; never evaluate UCI as shell.
- [x] Run the same command. Expected: all pass.
- [x] Commit `feat(openwrt): model scoped UCI configuration backups`.

### Task 2: Verified SSH and remote publication

**Files:** Create `backup-openwrt.mjs`, `backup-openwrt.test.mjs`, `packages/runtime/app/worker/openwrt_worker.py`, `tests/test_openwrt_worker.py`; modify `packages/runtime/app/worker/gui_worker.py`.

**Interfaces:** Consumes Task 1. Produces `createOpenWrt({cliPath?, launcherPath?, workDir?, execute?})` with `snapshot(connection, ctx)`, `test(definition, ctx)`, `capture(definition, ctx)`, `prepare(definition, root, ctx)` and `apply(definition, prepared, ctx)`, `close()`. Prepared value binds package digest, target digest and candidate. Worker stdin JSON is private; stdout is bounded JSON with safe error codes.

- [x] Write failing tests for strict host-key/password/key handling, bounded subprocess output, abort/deadline, read-only snapshot, stale digest/lock rejection, original stopped service, reload failure rollback and disconnect uncertainty. Remote fixture must execute real transaction shell scripts against isolated paths, not assert mocked method calls.
- [x] Run `node --test backup-openwrt.test.mjs` and `python3 -m unittest discover -s tests -p test_openwrt_worker.py -v`. Expected: missing feature failures.
- [x] Implement supervised worker launch, Paramiko with no local agent/key discovery, fixed remote scripts, remote configuration lock/journal and atomic candidate replace. Verify UCI in an isolated directory, conditional service reload and guarded rollback. Keep secrets out of argv/logs.
- [x] Run both commands. Expected: all pass.
- [x] Commit `feat(openwrt): add verified SSH configuration transactions`.

### Task 3: Sources, targets and historical state

**Files:** Modify `backup-model.mjs`, `backup-entity-validation.mjs`, `backup-store.mjs`, `backup-sources.mjs`, `backup-targets.mjs`; create `backup-openwrt-integration.test.mjs`.

**Interfaces:** Consumes Tasks 1/2 adapter via dependency injection. Source read returns a private `files` tree with the category JSON. Target consumes a matching single-file `files` tree and requires a validated prepared confirmation in context. Public projections redact credentials; private configuration export retains them. New receipt kind `openwrt-configuration` carries only category/count/applied status.

- [x] Write failing tests for model defaults, credential edits, nested public generation secrecy, private export/import, one category per source task, Duplicity compatibility, matching recovery targets, scheduled/replace restore rejection and cross-category failure before writes.
- [x] Run `node --test backup-openwrt-integration.test.mjs`. Expected: feature failures.
- [x] Implement types, capabilities, staged source/target adapters, immutable generation identity and safe receipts. Keep existing schema 3 JSON rows backward compatible.
- [x] Run `node --test backup-openwrt-integration.test.mjs backup-model.test.mjs backup-store.test.mjs backup-sources.test.mjs backup-targets.test.mjs`. Expected: all pass.
- [x] Commit `feat(openwrt): integrate categorized backup and restore targets`.

### Task 4: Preflight and confirmed execution

**Files:** Modify `backup-workflow.mjs`, `backup-gateway.mjs`, `backup-automation.mjs`; create `backup-openwrt-workflow.test.mjs`.

**Interfaces:** Produces `workflow.testSource(uid,id,body,signal)`, SSH branch of `testTarget`, and `workflow.previewOpenWrtRestore(uid,id,{expectedRevision},signal) -> {token,category,sourceCount,targetCount,host,expiresAt}`. `submit` requires `confirmationToken` for OpenWrt restores; internal admission consumes it once and binds current task/generation/package/target state. HTTP: `POST sources/:id/test`, `POST tasks/:id/openwrt-preview`.

- [x] Write failing workflow/gateway tests for preview without publication, required/expired/consumed/cross-user tokens, changed revisions/package/target, explicit zero records, concurrent categories and final safe outcomes. Cover direct API calls and stop behavior.
- [x] Run `node --test backup-openwrt-workflow.test.mjs`. Expected: feature failures.
- [x] Implement preview using the fixed recovery point, one-use token admission, remote revalidation, device coordination and safe errors. A queued run must not silently use a later target or confirmation. Shutdown must stop workers and remove private staging.
- [x] Run `node --test backup-openwrt-workflow.test.mjs backup-workflow.test.mjs backup-automation.test.mjs backup-gateway.test.mjs`. Expected: all pass.
- [x] Commit `feat(openwrt): require bound previews before scoped restores`.

### Task 5: Forms and recovery UX

**Files:** Create `src/backup-openwrt.jsx`, `scripts/check-openwrt-ui.mjs`; modify `src/backup-definitions.jsx`, `src/backup-panels.jsx`, `src/backup-ui.jsx`, `src/backup-api.mjs`, `src/backup-app.jsx`, `src/backup-workspaces.jsx`.

**Interfaces:** Consumes model public fields and Task 4 API. Shared SSH fields support default 22/root, password/private key conditional requirements, known_hosts and preserving saved credentials. Recovery form may select an existing matching OpenWrt target; execution opens a fresh preflight count confirmation.

- [x] Write failing Playwright coverage for both source/target names, required fields, saved-secret editing, connection tests, source task creation, matching target recovery, preview replacement counts and explicit 0-record clearing.
- [x] Run `node scripts/check-openwrt-ui.mjs`. Expected: missing UI failures.
- [x] Implement forms, compatible choices, read-only tests, manual confirmation, operation outcomes and Chinese error messages. Existing directory recovery remains available.
- [x] Run `npm run build` and `node scripts/check-openwrt-ui.mjs`. Expected: both builds and browser checks pass.
- [x] Commit `feat(openwrt): expose SSH sources and confirmed category restores`.

### Task 6: Runtime artifacts and isolated acceptance

**Files:** Modify `README.md`, packaging rules if needed; create `scripts/check-openwrt-linux.mjs` and `docs/validation/2027-01-02-openwrt-static-config-ssh.md`.

**Interfaces:** Real packaged worker, Paramiko, SSH endpoint and UCI/dnsmasq fixture exercise the same production paths as Tasks 1–5, with synthetic configuration only.

- [x] Add acceptance checks that fail if the actual Docker/fnOS runtime omits the SSH worker or cannot round-trip host/domain via SSH and Duplicity.
- [x] Run isolated Linux acceptance. Expected: failure until packaging/fixture integration is complete.
- [x] Complete artifact collection and run real SSH/UCI/dnsmasq plus Duplicity restore tests, stale-target, key mismatch, stopped service and rollback checks. Record exact environment and any unverified platform limits; never substitute unit tests for a claimed real-device result.
- [x] Run `npm test`, `python3 -m unittest discover -s tests -v`, `npm run build`, the OpenWrt UI and Linux acceptance commands, and `git diff --check`. Expected: all applicable checks pass with explicit platform skips.
- [x] Commit `test(openwrt): verify packaged SSH backup and restore workflows`.

## Final Verification and Review

Run a fresh whole-branch review against this plan, the spec and the five Review Focus cases. Fix important findings with reproducing tests, run the complete suite, record the final evidence, and leave the feature branch ready for review without merging, pushing or deploying. No user production router is a test fixture.

## Execution Handoff

User explicitly requested continuation until completion. Execute the plan natively under executing-plans; the plan does not require another user approval turn.

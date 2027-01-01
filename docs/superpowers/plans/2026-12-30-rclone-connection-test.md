# rclone Connection Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 将 Remote “可用”改为“配置检查通过”，并提供可选路径、默认根目录的独立只读连接测试。

**Architecture:** 增加受控的 rclone probe，由现有 engine 提供可信程序发现与统一停止入口；工作流核对配置版本并通过现有网关暴露 API。React 侧面板展示测试路径、当前请求的结果和重试操作，结果不持久化。

**Tech Stack:** Node.js 22、node:test、React 19、Express 5、现有原生 db-cli 进程监管、rclone、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-30-rclone-connection-test-design.md`（已获用户批准，用户同时授权开发，当前会话直接执行）。

## Global Constraints

- 配置检查状态文案必须是“配置检查通过”；成功文案必须是“连接测试通过（可读取目录）”。
- 测试只使用已保存 Remote，`path` 可选；空字符串和 `/` 表示该 Remote 默认根位置。
- 不依赖 Duplicity、备份目标或任务；不写远端、不返回目录内容或原始 stderr、不持久化测试结果。
- 默认总超时 30 秒；请求取消、服务关闭时结束受监管进程；保留 TLS/SSH 严格校验。
- 配置版本变化拒绝请求；路径、Remote 或配置变化清除旧结果；fnOS 和 Docker 共用 API。
- 不引入依赖；中文界面，英文 Conventional Commits，禁止 Co-Authored-By。

## Review Focus

- SFTP 默认目录不能因输入 `/` 被切到服务器 `/`：测试归一化和 CLI 参数。
- 大目录大量输出不能消耗内存或提前误判成功：丢弃 stdout，等退出状态；测试大量输出后失败。
- 关闭面板/取消/服务停止必须终止请求及子进程：测试取消、停止和清理，浏览器验证关闭路径。
- 配置在请求期间变化不能留下旧的“成功”：服务端执行前后版本检查，浏览器验证刷新及结果失效。
- 根目录禁止列举但具体路径可读，以及对象存储空前缀：协议 fixtures 验证并保留准确说明。

---

### Task 1: Bounded rclone probe and engine lifecycle

**Files:** Create `backup-rclone-probe.mjs`, `backup-rclone-probe.test.mjs`; modify `backup-engine.mjs`.

**Interfaces:**
- Consumes: trusted `findRclone(): Promise<string|null>`, `launcherPath`, `workDir`, optional `caFile`.
- Produces: `createRcloneProbe(options)` → `{test({remote,path,config,signal}): Promise<void>, stop(): Promise<void>}`; engine exposes `testRclone(args)` and stops probes in `stop()`.

- [x] Write failing tests `root and nested paths use bounded read-only argv and isolated env`, `large output and failed exit never become success`, `timeout cancellation and stop reap children and clean private directories`, `missing rclone and unsafe config fail before spawn`. Assert no external RCLONE/AWS/proxy environment, 30_000 default, no Duplicity invocation, valid private config and CA handling; include SSH identity error classification.
- [x] Run `node --test backup-rclone-probe.test.mjs`; verify missing-module failure.
- [x] Implement probe using existing db-cli supervisor, private per-request directory, streaming stdout discard, bounded stderr classification, one-level `lsf`, fixed retry/time limits and hard deadline. Validate Remote/path at the execution boundary. Preserve persistent configuration. Expose engine methods without changing existing backup runner.
- [x] Run `node --test backup-rclone-probe.test.mjs backup-engine.test.mjs`; require zero failures.
- [x] Commit `feat(rclone): add bounded read-only connection probe` by explicit paths.

### Task 2: Standalone workflow and gateway

**Files:** Modify `backup-workflow.mjs`, `backup-gateway.mjs`, `src/backup-api.mjs`; create `backup-rclone-connection.test.mjs`.

**Interfaces:**
- Consumes Task 1 `engine.testRclone({remote,path,config,signal})`.
- Produces workflow `testRclone(uid,name,{expectedRevision,path?},requestSignal)` and `POST /api/rclone/remotes/:name/test` returning `{state:'readable',remote,path,testedAt}`.

- [x] Write failing tests for a Remote with zero targets/tasks and missing Duplicity; default/explicit root and Unicode nested paths; invalid payload/path; missing/incomplete Remote; stale revision before/after execution; concurrent config mutation rejection; cancellation and safe errors. Exercise authenticated gateway and Docker proxy; no CSRF token must reject before probe.
- [x] Run `node --test backup-rclone-connection.test.mjs`; expect absent API failures.
- [x] Implement request validation, version checks, existing workflow mutex, lifetime/request cancellation and a single checked selected-Remote snapshot (including the SSH host key). Call rclone probe directly, avoid engine.status() Duplicity discovery and avoid store writes. Map probe-only errors to useful safe Chinese messages.
- [x] Run `node --test backup-rclone-connection.test.mjs backup-workflow.test.mjs backup-gateway.test.mjs`; require zero failures.
- [x] Commit `feat(rclone): expose independent remote connection tests` by explicit paths.

### Task 3: UI, real protocol acceptance and final verification

**Files:** Modify `src/backup-rclone.jsx`, `src/backup-app.jsx`; create `scripts/check-rclone-connection-ui.mjs`; modify `.github/workflows/docker.yml`, `docker/check-protocols.mjs`, `scripts/check-real-rclone.mjs`; update `README.md` and validation/handoff docs.

**Interfaces:**
- Consumes Task 2 POST and result/error payloads.
- Produces `RcloneConnectionTest({remote,revision,busy,onTest,onCancel})` with optional path and local transient result; `RcloneWorkspace` adds `onTest`.

- [x] Create browser assertions for exact status/button copy, zero-target standalone entry, default path, result remote/path/time, path-edit clears result, failure retry preserving path, config change rejection/result invalidation, switch/close result clearing, cancellation and 320px/390px layout. Initial run after build must fail at missing test button.
- [x] Implement panel with saved configuration revision, request cancellation, result-scoped UI state, no persisted online badge. Use a scoped request lifecycle so stale requests cannot populate a new panel.
- [x] Extend existing real S3/WebDAV/SMB and SFTP fixtures to call independent test before a target/task exists, plus missing-directory/empty-prefix and invalid-credential/strict-transport cases where supported. Wire new browser acceptance into CI for HTTP and HTTPS.
- [x] Run `npm test`, `python3 -m unittest discover -s tests -v`, `npm run build`, `node scripts/check-rclone-connection-ui.mjs` and `--https`, and existing Remote/import browser regression. Run available Linux/protocol acceptance; accurately record unavailable host facilities.
- [x] Review branch diff against approved spec, record validation and remaining platform limitations, update handoff, mark this plan complete, commit `feat(rclone): add standalone connection test panel` by explicit paths.

## Final review fixes

- [x] Reject ordinary-file paths while retaining empty-directory/S3-prefix behavior; real protocol regression reproduces the original false success.
- [x] Pass only the selected Remote from one validated read as a logical config string; materialize its host key privately, bind host-key bytes into revision, and recheck revisions after non-canceled failures too.
- [x] Recover private `probe-*` snapshots only after exclusive instance ownership on Docker/fnOS startup, validating directory ownership/mode and supervisor identity. Cover incomplete snapshots, SIGKILL, unsafe links and stale PIDs.
- [x] Final whole-suite and protocol reruns, review notes and cleanup.

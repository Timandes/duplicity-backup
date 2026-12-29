# Persistent rclone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 应用持久 rclone.conf、导入及 UI remote 管理，提交推送并升级 NAS-11。
**Architecture:** 文件管理器是当前配置事实来源；工作流协调文件和现有 SQLite 派生快照。引擎当前配置直接使用该文件，历史位置使用私有历史文件。
**Tech Stack:** Node 22.13+、React 19、SQLite、系统 rclone、现有 fnOS 网关。
**Spec:** `docs/superpowers/specs/2026-12-13-persistent-rclone-design.md`

## Global Constraints

- 非 root、目录0700/文件0600、仅系统rclone，保留原有后端白名单和历史代次。
- 中文 UI，英文 Conventional Commits，无 Co-Authored-By，Git Flow feature 分支。
- 不读取用户现有配置或引用路径；UI 上传/粘贴导入；现有配置和源数据升级保留。

## Review Focus

- 崩溃发生在文件更新与数据库同步之间：重新读取应修复派生状态。
- 相同 remote 名在旧目标中对应不同服务器：迁移后不能串仓库。
- 导入同名冲突及不支持字段：不静默覆盖、丢弃或执行本地文件/命令。
- 配置改动后旧恢复点：仍访问旧位置，轮换秘密不丢历史恢复能力。
- 文件权限/链接和秘密输入：持久文件不能变宽，API/参数/日志不泄漏秘密。

### Task 1: Persistent file manager

**Files:** Create `backup-rclone.mjs`, `backup-rclone.test.mjs`, `backup-rclone-schema.mjs`; modify `backup-model.mjs`.
**Interfaces:** `createRcloneConfig({directory,obscure})`: `read()`, `list()`, `preview(config)`, `importConfig(body)`, `saveRemote(name,body)`, `deleteRemote(name,revision)`, `selected(name)`, `runtimePath(target)`, `migrate(legacyTargets)`; public responses exclude secrets.
- [x] Write/run failing tests for import merge/conflicts, restart, permissions/links, external SFTP paths, blank secret preservation and safe errors.
- [x] Implement standard INI serialization and strict private atomic writes; selected validators reuse network allowlists; test injected write failures preserve original bytes.
- [x] Run `node --test backup-rclone.test.mjs backup-model.test.mjs`; expected all pass; commit manager.

### Task 2: Workflow, migration and engine

**Files:** Modify `backup-store.mjs`, `backup-workflow.mjs`, `backup-engine.mjs`, `backup-gateway.mjs` and matching tests.
**Interfaces:** Workflow exposes `rcloneRemotes/previewRclone/importRclone/saveRclone/deleteRclone`; engine receives internal `rcloneConfigPath`. Store has legacy migration and current-file synchronization methods.
- [x] Write/run failing tests for old same-name targets, idempotent restart, shared remote edits, historical location and deletion guards, stale revisions and busy operations.
- [x] Add API routes under existing administrator/CSRF gateway; inject manager using store state directory; derive current target config from managed remote; serialize writes with operations.
- [x] Use persistent runtime path and system stdin obscure; run workflow/store/engine/gateway tests and full `npm test`; expected no failures; commit integration.

### Task 3: UI configuration management

**Files:** Create `src/backup-rclone.jsx`, `scripts/check-rclone-ui.mjs`; modify panels/app/workspaces, API messages and existing UI checks.
**Interfaces:** Remote list supplies redacted fields/revision; target form selects ready remote; manager panels emit preview/import/save/delete requests.
- [x] Add failing browser tests for upload/paste, preview conflicts, create/edit secrets/clear, reference blocked delete, selection and dirty/busy guards.
- [x] Implement reference table/panel layouts and structured fields, file picker and paste import, confirm affected targets/tasks, and remote selector in target forms.
- [x] Build then run both UI suites HTTP/HTTPS; expected pass; commit UI.

### Task 4: Delivery and acceptance

**Files:** Update version/README/CHANGELOG/validation docs and CI; actual FPK under dist only.
- [x] Run full backend/Python, source and actual package browser checks; add Linux real managed-rclone backup/restore coverage; expected pass.
- [x] Fresh whole-branch review under executing-plans; fix material findings with red/green tests.
- [x] Commit/push feature, observe CI; assemble verified 0.1.5 debug FPK and update NAS-11 through normal application center with existing authorization.
- [x] Verify payload, private file metadata, import/editor/restart preservation on synthetic data; record evidence in repo and knowledge conclusions in LLMKB. Do not import actual user credentials or run business backups.

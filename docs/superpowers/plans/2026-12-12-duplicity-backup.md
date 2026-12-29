# Duplicity Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 构建内置 duplicity、复用 PBS 应用 UI 的独立飞牛备份 FPK。

**Architecture:** 复用参考项目的 CSS/交互组件、共享授权与原生文件发布辅助程序；以独立模块实现目标、仓库代次、duplicity 进程和恢复点。Node 网关只监听私有 Unix Socket，SQLite 保存应用状态。

**Tech Stack:** Node.js 22.13+ / SQLite / Express / React / Vite / C / Python 构建脚本 / duplicity 3.2.2。

**Spec:** `docs/superpowers/specs/2026-12-12-duplicity-backup-design.md`

## Global Constraints

- rclone 使用 fnOS 内置版本，不再随 FPK 分发；依赖应用只有 nodejs_v22。
- x86-64、非 root、共享授权及当前管理员 ACL、HTTP/HTTPS 同源保护。
- UI 保留参考项目左导航、中央工作区、右侧操作面板；全中文。
- 独立身份 duplicity-backup；CLI 全局入口 duplicity-backup-cli。
- 无定时、自动清理、覆盖恢复；旧仓库代次可恢复。
- 英文 Conventional Commits，无 Co-Authored-By，feature/duplicity-backup 分支；当前空项目直接建仓，不创建 worktree。

## Review Focus

- 目标地址或加密设置改变后，旧代次仍能使用原配置恢复（Task 1）。
- rclone 导入不得通过命令字段或本地后端绕过共享授权（Task 1）。
- 恢复点必须来自完整备份链；部分/未知输出不得被当作成功（Task 2）。
- 操作取消/服务停止不能留下 GPG/rclone 子进程或误杀其他应用（Task 2/5）。
- 本地仓库与来源嵌套、授权撤销、已有恢复目录必须在实际文件访问前拒绝（Task 3）。

### Task 1: 目标、选项、代次和私有状态

**Files:** `backup-model.mjs`, `backup-store.mjs`, `backup-model.test.mjs`, `backup-store.test.mjs`, `package.json`, `package-lock.json`, `LICENSE`, `NOTICE`。

**Interfaces:** `parseTarget(body)` 生成校验过的公开字段/私有凭据；`parseOptions(body)`；`createStore({stateDir})` 提供 init/listTargets/createTarget/updateTarget/deleteTarget/listTasks/createTask/updateTask/deleteTask/generations/resolveGeneration/listRuns/saveRun。

- [x] 写测试：local/原生/rclone 目标校验，禁止配置执行命令与本地引用，口令/配置不回显，目标引用删除409，配置变更生成新代次并保留旧秘密，坏库不重置。
- [x] 运行 `node --test backup-model.test.mjs backup-store.test.mjs`，观察缺模块失败。
- [x] 实现严格字段校验、0700/0600 SQLite、事务、版本比较和代次冻结；无旧 PBS 状态迁移。
- [x] 重跑同命令，期望全部通过；提交 `feat(storage): add targets and versioned backup repositories`。

### Task 2: duplicity 执行和恢复点

**Files:** `backup-engine.mjs`, `backup-collections.mjs`, `backup-engine.test.mjs`, `backup-collections.test.mjs`, `native/db-cli.c`。

**Interfaces:** `parseCollections(text)` 返回完整链的 `{id,time,type,chain}`；`createEngine({cliPath,rclonePaths,workDir})` 提供 status/run/stop，run 接受结构化 operation/generation/repository/source/destination/time/signal，不接受任意命令。

- [x] 写测试：实际 argv、秘密只入受限环境、无 rclone 本地可执行、取消进程组、完整/不完整链/乱码输出分类。
- [x] 运行 `node --test backup-engine.test.mjs backup-collections.test.mjs`，观察失败。
- [x] 固定可执行路径、私有 rclone PATH 入口、隔离 HOME/缓存/工作目录、GPG 环境、按进程组取消、机器可读状态解析；原生 SSH/TLS 验证保持开启。
- [x] 重跑上述测试，期望通过；提交 `feat(engine): execute duplicity and read complete recovery points`。

### Task 3: 共享文件操作与工作流网关

**Files:** `backup-files.mjs`, `backup-shares.mjs`, `backup-space.mjs`, `native/db-publish.c`, `backup-workflow.mjs`, `backup-gateway.mjs`, `backup-workflow.test.mjs`, `backup-gateway.test.mjs`。

**Interfaces:** 复用 `createShareProvider()/stageSource()/publishRestore()`；`createWorkflow({store,engine,shares,tempDir})` 公开 CRUD/backup/points/restore；`createGatewayApp(options)` 提供 `/app/duplicity-backup/api/*`。

- [x] 写工作流/HTTP 测试：权限、CSRF、旧版本409、全局互斥、嵌套本地目标拒绝、恢复必须在实时恢复点内、失败历史、已有目标拒绝。
- [x] 运行 `node --test backup-workflow.test.mjs backup-gateway.test.mjs`，观察失败。
- [x] 复用已审阅的文件句柄授权与新目录原子发布，补本地目标固定句柄和生命周期，串接 Task 1/2；应用状态分开返回两程序可用性；只读开发预览。
- [x] 重跑上述测试，期望通过；Linux 文件/跨卷测试保留平台标记；提交 `feat(workflow): add authorized backup and restore gateway`。

### Task 4: 复用 UI 与交互闭环

**Files:** `src/backup-app.jsx`, `src/backup-panels.jsx`, `src/backup-api.mjs`, `src/backup-app.css`, `src/backup-ui.jsx`, `index.html`, `vite.config.js`, `scripts/check-browser.mjs`。

**Interfaces:** 使用 Task 3 API，目标表单不读取秘密，恢复点支持代次切换；保持参考项目布局和响应式面板。

- [x] 写浏览器流程：目标/任务 CRUD、备份/读取恢复点/新目录恢复、状态错误、无授权、未保存提示。
- [x] 构建前运行浏览器脚本，期望入口尚不存在失败。
- [x] 复制 CSS/通用 UI，替换 PBS 连接及 pxar 表单为 duplicity/rclone 目标和选项；独立品牌与路径，清除所有 PBS 专属功能。
- [x] `npm run build` 和配置浏览器检查通过；提交 `feat(ui): adapt backup workspace for duplicity and rclone`。

### Task 5: 私有运行环境、服务与 FPK

**Files:** `upstream/*.json`, `scripts/build_runtime.py`, `scripts/build-fpk.py`, `scripts/build-native-helper.mjs`, `backup-service.mjs`, `packages/duplicity-backup/**`, `.github/workflows/check.yml`, `tests/test_build_fpk.py`。

**Interfaces:** `build_runtime` 复用原 CLI 的 fetch/stage；`build-fpk.py` 组装 GUI/服务/CLI 并使用官方 fnpack 回读校验，保留许可证。

- [x] 写打包/生命周期测试：独立身份、无 rclone/PBS 依赖、CLI 链接不冲突、停止只针对本应用、升级保留/卸载确认。
- [x] 运行相关测试观察失败。
- [x] 合入锁定运行环境；适配 service/uninstall/manifest/UI socket；构建只包含生产依赖。添加 Linux CI 非 root 备份恢复及真实包回读。
- [x] `python3 -m unittest discover -s tests -v`、生命周期测试、FPK 本机构建和回读通过；提交 `feat(packaging): bundle duplicity runtime with fnOS application`。

### Task 6: 集成验收与交付

**Files:** `README.md`, `CHANGELOG.md`, `docs/validation/2026-12-12-local.md`, 集成测试脚本。

**Interfaces:** 前述全部实现的公共接口与真实 CLI，独立临时目录，不触碰用户备份。

- [x] 完整 Node/Python 测试与 UI 构建，隔离 Linux 真实 duplicity 全量/增量/加密/指定点恢复摘要验证，rclone 后端使用独立测试工具；不能执行的环境明确记录。
- [x] 实际 FPK 内容、路径/权限/链接/版本回读，确认无 rclone，HTTP/HTTPS 浏览器闭环。
- [x] 使用独立审阅者检查整个分支；对重要问题补失败测试并修复，复跑受影响套件。
- [x] 写使用、构建和限制说明并提交 `docs: document backup application and validation`；保留 feature 分支，不推送、不发布、不安装 NAS。

## Execution

用户已明确确认继续实施；当前会话由主代理按 native 方式连续完成，最后一次独立代码审阅。平台限制不得转化为虚假验收结论。

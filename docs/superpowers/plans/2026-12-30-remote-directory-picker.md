# Remote Directory Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 新建、编辑 rclone 目标时保留手填路径，并能通过已确认的对话框浏览、选择已有远端目录。

**Architecture:** 浏览按已保存的 Remote 发起，与目标保存及备份任务独立。后端固定调用受监管的 rclone，只返回当前层目录；每次使用所选 Remote 的私有配置快照并在返回前复核配置 revision。前端增加独立目录选择组件，确认后才修改原表单。

**Tech Stack:** Node.js 22、React 19、Express 5、现有 rclone 和 `bin/db-cli`、node:test、现有 Playwright 工具；无新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-30-remote-directory-picker-design.md`

## Global Constraints

- 仅 rclone“远端路径”；不创建远端目录，不改变目标保存、任务关联确认和仓库代次规则。
- 与执行器 `remote:/<path>` 的路径语义一致，沿用既有路径长度和字符限制；根目录回填空字符串。
- 应用配置、凭据及 TLS/SSH 身份验证沿用现有机制；客户端不提交凭据，不回显配置正文或原始 CLI 错误。
- 每次 30 秒、最多 2,000 个直接子目录、最多 2 MiB 命令输出、最多 2 个同时进行的浏览；超限明确失败，不静默截断。
- Docker 与 fnOS 共用实现；固定 executable 和参数数组，禁用 shell，支持取消、工作流关闭及子进程清理。
- 分支 `feature/remote-directory-picker`；所有工作仅在 `.worktrees/remote-directory-picker` 内，原目录保持 `cb3a2cb`。提交使用英文 Conventional Commits，不添加 Co-Authored-By。

## Review Focus

- 只有 bucket/共享子路径权限、没有根层枚举权限：允许从手填路径开始，根层错误不能阻断已知路径。
- Remote 在浏览中被替换或删除：丢弃旧配置结果，保留表单草稿，提示重新读取。
- 快速切换目录、取消或 Escape 后旧请求才返回：旧结果不能更新列表、回填路径或污染新对话框。
- 远端目录名含模型不支持的字符，或 CLI 返回越界/嵌套 Path：不允许进入或选择不支持的名称，拒绝结构不可信的输出。
- HTTP 中断或应用停止发生在启动/读取过程中：终止浏览及其后代，清理快照，释放并发名额，保留主表单。

---

### Task 1: 受限的远端目录执行与配置快照

**Files:** Create `backup-rclone-browser.mjs`, `backup-rclone-browser.test.mjs`; modify `backup-rclone.mjs`, `backup-rclone.test.mjs`, `backup-engine.mjs`, `backup-engine.test.mjs`.

**Interfaces:**
- `remoteDirectoryPath(value: string): string`：沿用 `relativePath` 和 rclone 目标额外字符限制；空值为根目录。
- `parseRemoteDirectories(output: string, parentPath: string): Array<{name, path, selectable, reason?}>`：只接受当前层目录 JSON，最多 2,000 项；不支持的名字显示但不可选择，结果按名称稳定排序。
- `createRcloneBrowser({resolveBinary, launcherPath, workDir, caFile?, timeoutMs=30000, maxBytes=2097152})` 返回 `{list({remote,path,type,configPath,signal}), close()}`；list 返回上述目录数组。`type` 由服务端配置快照确定，供 S3 存在性检查使用。
- `rcloneConfig.withBrowseSnapshot(name, expectedRevision, operation)`：在配置写队列内检查 revision 和完整性、建立仅含所选 Remote 的 0600 不变快照及已物化的 host-key 引用，释放队列后调用 `operation({revision,configPath,type})`，finally 删除本次快照。成功后复读 revision，不一致报 `rclone_changed`。
- `engine.browseRclone({remote,path,type,configPath,signal})` 委托该执行器；`engine.stop()` 同时停止浏览执行器。

- [x] 写失败测试：`remoteDirectoryPath('../x')`、`remoteDirectoryPath('a:b')` 拒绝；根目录和 `bucket/中文目录` 通过；目录列表拒绝坏 JSON、非数组、越界 Path、重复项和 2,001 项，文件不作为目录返回；受限名字标注不可选择。
- [x] 写失败测试：所选配置快照只包含指定 Remote，文件权限 0600、无秘密进入 argv，配置变更不改变正在使用的快照，结束/失败均清理；前后 revision 不一致拒绝结果。
- [x] 运行 `node --test backup-rclone-browser.test.mjs backup-rclone.test.mjs`，确认失败来自尚未实现的接口。
- [x] 实现路径/输出校验和快照接口；复用现有配置目录验证与 `materialize`，不扩大允许的 rclone 配置字段。
- [x] 写失败执行器测试：固定参数按 `remote:/path` 调用非递归 `lsjson`，已知子路径不触发根枚举；30 秒超时、2 MiB 输出上限、退出失败、取消及 close 等待清理；原始诊断不能进响应。使用合成 executable 测控制流，生产使用 `findSystemRclone`。
- [x] 实现浏览执行器并接入 engine；复用 `bin/db-cli` 监管后代和父进程死亡，隔离浏览暂存目录，避免影响既有 duplicity 进程收据扫描。CLI 参数先核对锁定运行时支持，再固定为目录、深度 1 的 JSON 输出。
- [x] 运行 `node --test backup-rclone-browser.test.mjs backup-rclone.test.mjs backup-engine.test.mjs`；全部通过。
- [x] 提交 `feat(rclone): add bounded remote directory browsing`。

### Task 2: 工作流与网关浏览接口

**Files:** Modify `backup-workflow.mjs`, `backup-gateway.mjs`, `backup-workflow.test.mjs`, `backup-gateway.test.mjs`, `backup-errors.mjs`, `src/backup-api.mjs`.

**Interfaces:**
- `workflow.browseRclone(uid, remote, body, requestSignal)`；body 精确为 `{path, expectedRevision}`；返回 `{remote,path,revision,directories}`，directories 为 Task 1 的结果。
- `POST /api/rclone/remotes/:name/directories`（现有网关前缀下）；传递请求取消 signal，沿用管理员、同源、CSRF 验证。
- 错误沿用 `rclone_changed`、`rclone_remote_missing`、`rclone_not_ready`、`invalid_path`、`rclone_unavailable`、`cli_timeout`、`cli_permission_denied`、`cli_auth_failed`、`cli_tls_failed`、`operation_interrupted`；补充 `remote_directory_missing`、`invalid_directory_listing`、`directory_listing_limit` 和 `directory_browse_busy`，仅映射明确诊断，不把权限/网络错误当成空目录或目录不存在。

- [x] 写失败测试：不创建目标即可浏览；无配置、坏 revision、额外请求字段和非法路径不启动 CLI；只返回目录与脱敏错误；不创建任务或运行记录。
- [x] 写失败测试：第三个并发浏览被拒绝，取消/失败释放名额；浏览不占备份仓库锁；工作流关闭取消全部浏览并等待快照清理。
- [x] 写失败 HTTP 测试：无身份、非管理员、跨站、缺 CSRF 被拒绝；合法请求契约正确；HTTP 断开取消执行；Remote 在读取中更改则返回冲突。
- [x] 运行 `node --test backup-workflow.test.mjs backup-gateway.test.mjs`，确认新用例失败。
- [x] 实现 tracked 浏览流程、最多 2 个并发、快照调用和返回前 revision 校验，注册 POST 路由及错误文案。使用独立于备份任务的 30 秒期限，不占全局修改锁。
- [x] 重跑上述两文件和 Task 1 测试，全部通过后提交 `feat(api): expose authenticated remote directory browsing`。

### Task 3: 对话框、实际表单接入与验收

**Files:** Create `src/backup-remote-directory-picker.jsx`, `scripts/check-remote-directory-picker.mjs`; modify `src/backup-panels.jsx`, `src/backup-app.jsx`, `src/backup-api.mjs`, `src/backup-app.css`, `scripts/check-standalone-ui.mjs`, `scripts/check-ui-parity.mjs`, `docker/check-protocols.mjs`, `.github/workflows/check.yml`, `.github/workflows/docker.yml`, `README.md`; create `docs/validation/2026-12-30-remote-directory-picker.md`.

**Interfaces:**
- `request(path, {method,body,signal})`：透传 AbortSignal，主动取消保留 AbortError，其他传输错误保持现有行为。
- `RemoteDirectoryPicker({remote,initialPath,revision,onBrowse,onValidate,onSelect,onClose})`；`onBrowse({path,expectedRevision}, signal)` 返回 Task 2 的响应；`onValidate(expectedRevision,signal)` 用当前 Remote 元数据验证列表的 revision；`onSelect(path)` 仅在成功读到当前目录且确认复核通过后触发。
- `TargetForm` 增加 `rcloneRevision`、`onBrowseRemote(remote,body,signal)`、`onValidateRemote(remote,expectedRevision,signal)`，仅 rclone 分支出现浏览按钮；回填沿用 `change({path})`。
- `scripts/check-remote-directory-picker.mjs` 可独立运行，启动合成工作流及实际构建产物，支持 `--https` 与现有 `DB_MODULE_ROOT`/`DB_PLAYWRIGHT_MODULE`。

- [x] 写失败浏览器用例：新建/编辑均可手填及浏览；定位现值；逐层进入、面包屑、上级、刷新、根目录空值回填；取消和 Escape 不改原值；确认后继续手改，保存仍有原关联任务确认。
- [x] 写失败用例：空目录、目录不存在、权限错误、已知 bucket 子路径不需根枚举、受限名称、未选 Remote、revision 冲突与草稿保留；快速导航及关闭重开时乱序响应不得覆盖新状态。
- [x] 写失败用例：320/390/650/1050/1440 宽度无横向溢出；背景不可操作、Tab 焦点约束、Escape 优先关闭选择器、关闭后焦点回浏览按钮；取消不中断其他后台任务。
- [x] 构建后运行新浏览器脚本，确认新增交互用例因组件缺失而失败。
- [x] 按已确认 Demo 实现独立组件和 CSS，使用原生 dialog 的模态焦点与背景隔离；保留界面原有样式。初始化路径不合法时说明并打开根目录，路径不存在时保留该位置并允许上级/根导航，错误状态不可确认。
- [x] 将浏览器脚本加入 Docker CI 和可选 fnOS/FPK 验收路径，确保新服务模块进入现有 `backup-*.mjs` 打包白名单。
- [x] 为现有本机合成协议验收补充真实 SFTP 根与子目录、SMB 共享层、S3 bucket/前缀的浏览和权限失败测试；需要 Linux/容器依赖时明确记录运行条件及跳过原因，不把模拟结果当真实通过。
- [x] 运行 `npm test`、`python3 -m unittest discover -s tests -v`、`npm run build`、新脚本 HTTP/HTTPS 和既有 `scripts/check-standalone-ui.mjs` HTTP/HTTPS；有可用 Docker 时运行相关真实协议验收。仅在新失败或新修改后重跑相关检查。
- [x] 更新 README、验收记录及计划复选项，记录通过/跳过/未验证内容；执行 `git diff --check`，提交 `feat(ui): select existing remote directories from target forms`。

## 当前基线与执行交接

- 新 worktree 起点为本次设计提交 `839590b`；原分支已恢复到 `cb3a2cb`。未自动合入其他分支的新功能，后续集成时应保留主线最新 Remote 表单和导入交互。
- Node.js `v22.23.3`；复用仓库现有、同锁文件的依赖安装，未修改依赖或 lockfile。
- 基线 `npm test`：183 项，130 通过、53 条平台/环境条件跳过、0 失败。
- 设计已获用户确认。计划已完成覆盖、接口一致性及 Review Focus 自检；用户已确认计划，选择由当前会话逐项实施。
- 三个任务已完成，独立审阅的三项 Important 已通过先失败后通过的测试修复并完成整套复验；接口按真实 S3 行为和确认时的版本检查补充，详见验收记录。保留功能分支与 worktree，未合并、推送或部署。

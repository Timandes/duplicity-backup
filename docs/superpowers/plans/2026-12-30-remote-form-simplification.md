# Remote Form Simplification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 按用户确认草图简化 Remote 创建表单，默认 SMB 并自动提供可手工接管的名称。

**Architecture:** 沿用字段 schema，加入高级字段标记和分组辅助函数。独立纯函数负责安全名称生成和名称模式转换；React 表单持有模式和草稿，提交已有 API 所需最终名称。复用现有浏览器验收脚本验证完整交互。

**Tech Stack:** React 19、JavaScript ES modules、Node test、Vite、Playwright（既有工具）。

**Spec:** `docs/superpowers/specs/2026-12-30-remote-form-design.md`

## Global Constraints

- 仅修改 Remote 表单及其字段/命名辅助代码，不增加依赖，不部署。
- 自动名称符合 `[A-Za-z][A-Za-z0-9_-]{0,63}`，最多 64 字符，不使用秘密或 URL 的用户信息、路径、查询参数。
- 新建默认 SMB；编辑保留原类型、只读名称、凭据保留/清除及关联确认机制。
- SFTP 主机密钥必填且可见；固定字段不展示；既有 API 契约保持。
- 代码/设计/计划文档在项目内；英文 Conventional Commits，不含 Co-Authored-By。

## Review Focus

- 长主机名与多个同名项：截断后追加后缀仍合法唯一（Task 1）。
- URL 含用户信息、路径、查询参数或无效/非 ASCII 主机：名称不泄漏秘密且有合法回退（Task 1）。
- 清空名称后直接保存、改秘密字段或切换类型：正确恢复生成；手工模式不改名（Task 1/2）。
- 编辑隐藏的高级秘密值：保留、替换、清除可用，保存失败保留草稿（Task 2）。
- 320px/390px 侧栏及切换类型：必填可达、顺序正确，无横向溢出（Task 2）。

### Task 1: 字段分组与名称规则

**Files:** Modify `backup-rclone-schema.mjs`; Create `src/backup-rclone-form.mjs`; Test `backup-rclone-form.test.mjs`.

**Interfaces:** `groupRcloneFields(type)` 返回 `{required,optional,advanced}` 的 `[key,spec][]`；`generateRemoteName(draft,existingNames=[]) -> string`；`changeRemoteName(value) -> {name,manual}`；`updateRemoteName(state,draft,existingNames=[]) -> {name,manual}`。

- [x] 写失败测试：SMB 必填仅 host，advanced 为 domain/port；SFTP 必填含 known_hosts 且固定项不展示；S3 常用字段顺序符合设计。
- [x] 写失败测试：`generateRemoteName({type:'smb',host:'nas-4'}) === 'smb-nas-4'`；WebDAV/S3 URL 仅取 hostname；回退 `smb-remote`；长名称与 `-2/-3` 冲突合法唯一；所有 secret 字段不影响名称。
- [x] 写失败测试：用户手工名称经更新不变；清空仅恢复模式不立即填回；后续更新生成；空白视为空。
- [x] 运行 `node --test backup-rclone-form.test.mjs`，确认因接口缺失失败。
- [x] 实现以上接口，schema 标记高级项，required 优先，不另设白名单。
- [x] 重跑该测试和 `node --test backup-rclone.test.mjs backup-model.test.mjs`；预期全部通过（平台跳过保留）。
- [x] 提交 `feat: define remote form grouping and automatic names`。

### Task 2: 表单集成与交互验收

**Files:** Modify `src/backup-rclone.jsx`, `src/backup-app.jsx`, `src/backup-app.css`, `scripts/check-rclone-ui.mjs`, `.github/workflows/docker.yml`; Create `scripts/check-remote-form-ui.mjs`.

**Interfaces:** 表单新增 `existingNames: string[]`，由 `remoteConfig.remotes` 提供；调用 Task 1 接口，`onSave(name,body)` 不变。

- [x] 扩展浏览器检查：新建默认 SMB；名称可空；字段顺序和 required 星号正确；高级项默认收起；切换四类型并验证必填可见。
- [x] 扩展浏览器检查：自动命名、手工锁定、清空后改字段、改类型、空名直接保存、自动同名编号、失败后名称/草稿保持。
- [x] 扩展浏览器检查：编辑保持名称；高级秘密保留/替换/清除；320/390/1440px 无溢出且按钮可访问。
- [x] 执行现有 browser runner，确认新行为断言先失败。
- [x] 集成表单分组、SMB 默认、名称状态和最终提交回退，添加必要样式，沿用所有已有凭据与确认逻辑。
- [x] 执行 `npm test`、`npm run build` 和当前独立版 `scripts/check-standalone-ui.mjs`、Remote 专项 `scripts/check-remote-form-ui.mjs` 的 HTTP/HTTPS 全套浏览器检查；预期无失败。若 sandbox 阻止 socket/监听，以提权方式验证。Remote 专项复用既有 checkRcloneUi 并加入 Docker CI。
- [x] 更新本计划完成状态，记录验证证据，提交 `feat: simplify remote creation form`。

执行方式：用户已要求按确认方案实现，采用当前会话逐任务执行；不再请求额外流程选择。

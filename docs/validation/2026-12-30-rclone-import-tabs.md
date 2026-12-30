# rclone 导入四 Tab 验证

设计：`docs/superpowers/specs/2026-12-30-rclone-import-tabs-design.md`。用户已确认 `docs/demos/rclone-import-tabs-demo.html` 后要求正式实现。

## 实现

- 顺序固定为粘贴文本、上传文件、个人配置、NAS 文件，默认个人配置。每个来源仅显示自身输入，统一预览按钮；未激活来源的字段不参与 HTML 必填校验。
- SMB/S3/SFTP/WebDAV 模板追加到末尾，保留原文，避开已有 Remote 名称，并选中新名称。模板使用已允许字段，不含示例秘密值。
- 上传仅显示文件名/大小，与粘贴草稿分开。UTF-8/64 KiB 校验、取消选择、异步读取被后续选择取代均有浏览器覆盖。
- 预览显示实际来源，个人/NAS 使用原有 sourceToken，上传/粘贴使用预览时的配置快照；返回修改保留草稿。原有同名替换、revision 和服务端脱敏规则保留。

## 已执行验证

- `node --test backup-rclone-templates.test.mjs`：5 项通过。模板经实际 `createRcloneConfig.preview` 验证；SFTP 可导入且正确标记待补主机密钥。覆盖追加分隔、重名及 UTF-8 字节边界。
- `npm test`：188 项，135 通过，0 失败，53 项按平台条件跳过（本机 macOS，Linux 专属文件/服务/生命周期检查不计为通过）。
- `npm run build`：Web 与 fnOS 构建均通过，无新增依赖。
- `node scripts/check-rclone-imports.mjs` 和 `--https`：真实网关、工作流和持久配置的四种来源预览/保存通过；测试来源和凭据均为合成。覆盖 Tab 顺序、默认选中、键盘、模板、草稿隔离、预览返回、上传限制和竞态、延迟个人发现、同名确认、脱敏、关联及删除。
- `node scripts/check-standalone-ui.mjs` 和 `--https`：两者通过，含个人配置不可用时默认页解释及从粘贴模板完成真实保存。
- 1440/1050/650/390/320px 导入页布局通过，无横向溢出；长个人路径、单选框和状态无重叠。实际截图保存在本地忽略目录 `dist/validation/rclone-import-*.png`。
- 当前 Docker CI 新增 HTTP/HTTPS 导入专项命令，后续 CI 将持续覆盖真实导入流程。

## 基线问题与验证边界

旧 `scripts/check-ui-parity.mjs:57` 的“备份运行中全局禁用任务切换”断言失败（`false !== true`）。同一位置的失败已用 `cb3a2cb` 的原测试及原界面复现；现有异步执行已允许后台任务继续。此次未修改该备份行为，新增独立的 `check-rclone-imports.mjs` 运行完整导入验收，避免依赖这项陈旧断言。

未运行 Linux 容器/实际 FPK/NAS 安装验收，未修改真实配置或发起备份。未推送、合并或部署。

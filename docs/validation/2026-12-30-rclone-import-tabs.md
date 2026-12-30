# rclone 导入四 Tab 验证

设计：`docs/superpowers/specs/2026-12-30-rclone-import-tabs-design.md`。用户已确认 `docs/demos/rclone-import-tabs-demo.html` 后要求正式实现。

## 实现

- 顺序固定为粘贴文本、上传文件、个人配置、NAS 文件，默认个人配置。每个来源仅显示自身输入，统一预览按钮；未激活来源的字段不参与 HTML 必填校验。
- SMB/S3/SFTP/WebDAV 模板追加到末尾，保留原文，避开已有 Remote 名称，并选中新名称。模板使用已允许字段，不含示例秘密值。
- 上传仅显示文件名/大小，与粘贴草稿分开。UTF-8/64 KiB 校验、取消选择、异步读取被后续选择取代均有浏览器覆盖。
- 预览显示实际来源，个人/NAS 使用原有 sourceToken，上传/粘贴使用预览时的配置快照；返回修改保留草稿。原有同名替换、revision 和服务端脱敏规则保留。

## 已执行验证

- `node --test backup-rclone-templates.test.mjs`：7 项通过。模板经实际 `createRcloneConfig.preview` 验证；SFTP 可导入且正确标记待补主机密钥。覆盖追加分隔、Unicode 空白段名重名、大量空行及 UTF-8 字节边界。
- `npm test`：190 项，137 通过，0 失败，53 项按平台条件跳过（本机 macOS，Linux 专属文件/服务/生命周期检查不计为通过）。
- `npm run build`：Web 与 fnOS 构建均通过，无新增依赖。
- `node scripts/check-rclone-imports.mjs` 和 `--https`：真实网关、工作流和持久配置的四种来源预览/保存通过；测试来源和凭据均为合成。覆盖 Tab 顺序、默认选中、键盘、模板、草稿隔离、预览返回、上传限制和竞态、延迟个人发现、同名确认、脱敏、关联及删除。
- `node scripts/check-standalone-ui.mjs` 和 `--https`：两者通过，含个人配置不可用时默认页解释及从粘贴模板完成真实保存。
- 1440/1050/650/390/320px 导入页布局通过，无横向溢出；长个人路径、单选框和状态无重叠。实际截图保存在本地忽略目录 `dist/validation/rclone-import-*.png`。
- 当前 Docker CI 新增 HTTP/HTTPS 导入专项命令，后续 CI 将持续覆盖真实导入流程。

## 独立审查修正

独立只读审查发现的两项重要边界和两项提示问题均已补充可复现回归，观察失败后修正并通过：

- 移除文本框字符截断，65,537 字符的实际浏览器插入保留全文，超出 UTF-8 字节限制时明确阻止预览。
- 模板段名按后端相同的逐行 trim 规则识别，NBSP/全角空格/CR 后缀不会漏判重名；64,000 空行的追加处理由约 1.6 秒降至约 4 毫秒（本机观测，不作为跨环境性能保证）。
- 预览服务端错误交由导入来源界面展示，切换来源或编辑后清除，避免残留到无关 Tab。
- 空文件、仅 BOM 文件及空白文本文件明确显示内容为空，不能以“可预览”状态继续。

最终 HTTP/HTTPS 导入专项包含以上边界及所有既有导入验收；两种 standalone 回归再次通过。审查未搁置其他行为，也无待处理发现。

## 基线问题与验证边界

旧 `scripts/check-ui-parity.mjs:57` 的“备份运行中全局禁用任务切换”断言失败（`false !== true`）。同一位置的失败已用 `cb3a2cb` 的原测试及原界面复现；现有异步执行已允许后台任务继续。此次未修改该备份行为，新增独立的 `check-rclone-imports.mjs` 运行完整导入验收，避免依赖这项陈旧断言。

上述功能验收未运行 Linux 容器/实际 FPK/NAS 安装验收，未修改真实配置或发起备份；当时未推送、合并或部署。

## 用户授权后的主干集成

用户要求提交、合并主干并推送后，以最新 `origin/main` 的 `7af4855` 为基底集成功能分支 `d479233`，保留已合入的默认 rclone 目标和简化 Remote 表单。

- 三处内容冲突分别保留了全部 CI 命令、Remote 自动命名参数及导入预览错误回调、简化表单与独立导入组件导出。
- 合并后的 `npm test`：199 项，146 通过，53 项按平台跳过，0 失败。
- Web/fnOS 两种生产构建通过。
- 当前 Docker CI 的六个浏览器验收命令均通过：`check-standalone-ui.mjs`、`check-remote-form-ui.mjs`、`check-rclone-imports.mjs` 各自的 HTTP 与 HTTPS。
- 验收均使用合成来源和临时持久配置，不读取或保存真实用户配置。

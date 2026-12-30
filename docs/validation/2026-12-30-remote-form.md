# Remote 表单简化验收

分支：`feature/remote-form-simplification`。基于用户确认的 Remote 分组交互草图。

## 行为

- 新建默认 SMB。先显示类型和实际必填项，随后显示 Remote 名称和常用选填项，高级选项默认收起。
- SMB 域/端口、WebDAV 服务商/Token、SFTP 端口及 S3 的低频参数归入高级选项。SFTP 主机密钥始终必填且可见。
- 名称可空；按类型与主机名生成，缺省回退 `类型-remote`。手工输入后固定，清空后再改其他配置恢复生成；清空后直接提交也能生成。自动同名追加编号，保留最长 64 字符限制；URL 用户信息/路径/查询和秘密不进入名称。
- 编辑保留原类型和只读名称；高级秘密字段保留/替换/清除与关联目标确认继续有效。

## 本机验证（macOS、Node 22.23.3）

| 检查 | 结果 |
| --- | --- |
| `node --test backup-rclone-form.test.mjs` | 最终 9 通过，0 失败；前轮连同 rclone/model 回归共 24 通过 |
| `npm test` | 最终 192 项：139 通过、53 平台跳过、0 失败 |
| `npm run build` | 独立版 dist-web 和 fnOS dist-fnos 构建均成功 |
| `node scripts/check-remote-form-ui.mjs`（HTTP / `--https`） | 均通过；真实 workflow、应用专用配置文件、导入/编辑/引用/删除，以及新增交互回归 |
| `node scripts/check-standalone-ui.mjs`（HTTP / `--https`） | 均通过；现有独立版完整工作流回归 |
| 1440、390、320px Remote 表单 | 高级项可展开，无页面或侧栏横向溢出 |

先补测试并复现新建类型 `s3 !== smb`，再接入表单并通过全部专项检查。新增纯函数测试覆盖 URL 信息隔离、IPv6、非 ASCII、空内容、连续重名及截断后缀。浏览器验证创建/编辑失败后草稿与名称状态、手工同名报错、直接空名提交，以及折叠高级秘密的保存/替换/清除。专项检查接入 Docker CI 的 HTTP/HTTPS 验收步骤。

macOS 沙箱禁止本机监听/socket，测试经提权重跑；平台跳过保持既有行为。Node SQLite 提示 experimental 为现有运行时警告。测试使用合成凭据与临时配置，不连接业务存储。不涉及生产部署、真实远端备份、Linux 运行时重新打包或发布。

## 独立审查与修复

按 executing-plans 技能由独立审查代理检查整个分支，发现两项 Important：宽松 URL 解析将缺主机地址的路径带入名称，以及 SFTP 主机密钥改用 textarea 后粘贴尾换行导致保存失败。两项均先由新增测试复现，再修复并完成上述整套最终验证。

自动命名现仅在 URL 有明确非空 authority 时提取 hostname；无主机或异常斜杠地址回退 provider/remote。SFTP 主机密钥恢复既有单行输入，粘贴尾换行的保存测试由 HTTP 400 转为 200，保持后端单行校验不变。

保留一项 Minor（测试覆盖）：四种类型切换在桌面验证；320/390px 的展开高级项和无横向溢出验证目前仅覆盖 SMB，尚未扩展到每种类型与宽度的全部组合。未观察到实际布局缺陷。

验收选择：复用既有 Remote 全套检查；鉴于旧 UI parity runner 还包含改版前任务流程，新增仅运行 Remote 检查的 runner，与当前 standalone runner 共同验收并接入 Docker CI。额外 fixture 的维护风险由共享检查和真实 workflow/config 文件断言约束。

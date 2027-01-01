# 组合 Remote 与依赖图合入主干

用户授权合并到 `main` 并推送。主干起点为 `1dccb20`，功能分支为 `feature/rclone-composition` 的 `4f366db`。

主干在本次实现期间加入了独立 Remote 连接测试。合并保留该入口、取消语义、错误说明、主机密钥变化检测，以及组合 Remote 的原表单/导入模板、依赖图和草稿保护。Target、数据库版本和 E&R 不变。

## 交互兼容修复

- 注册表 revision 同时覆盖物理配置和展开后的逻辑配置，保留主机密钥文件变化检测；Remote 元数据采用依赖图的完整状态。
- 独立连接测试使用所选 Remote 的完整冻结依赖闭包，拒绝无关配置；全部 SFTP 叶的主机密钥逐一写入私有临时文件。
- 新增两条回归先确认旧的单段限制失败，再验证多层组合闭包和两组主机密钥通过。
- 原连接测试界面与依赖图共存；补充四组合路径示例和 HTTP/HTTPS 交互验收。真实协议夹具保留原连接测试，并为 combine 选择映射子目录。

## 验证

- macOS `npm test`：324 项，264 通过、60 条件跳过、0 失败。
- Linux `node --test --test-concurrency=1`：330 项，326 通过、4 条件跳过、0 失败。
- `npm run build`：Web、fnOS 均通过。
- Python：20/20 通过。
- HTTP/HTTPS 四组页面验收全部通过：独立连接测试（含四组合和图）、原新建/导入及图、原备份恢复界面、Target 目录选择器。
- 真实锁定 rclone/Duplicity：四组合独立连接测试、full/points/restore、旧位置及旧 crypt 密码/盐恢复、重启通过；恢复摘要一致。
- 真实 S3、HTTPS WebDAV、SMB 以及 alias/crypt/combine：连接、备份恢复、目录浏览通过；不可信 TLS 被拒绝。

最初把真实协议检查与完整套件放在同一容器并行执行，四条恢复用例在扫描其他夹具进程的 `/proc` 时因 EACCES 失败；随后将完整套件放入独立容器复验，不更改进程身份保护。该首次运行不计作通过。

日志见 [本次合并验收目录](rclone-composition-main-merge/)。原功能验收及两个暂缓项见 [组合功能验收](2027-01-01-rclone-composition.md)。本次没有生成或发布新的 FPK，生产 NAS 未访问。

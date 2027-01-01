# 来源、处理器、目标与配置接管验证

2027-01-01，在 macOS arm64、Node.js 22.23.3、Python 3.15.3 和无头 Chromium 上使用临时目录及合成数据验证。未访问真实 NAS、用户仓库或云端账号。

## 本地结果

| 命令 | 结果 |
| --- | --- |
| `npm test` | 403 项，339 通过，64 项 Linux 专用检查跳过，0 失败、取消或待办。只有 SQLite 和 MockTimers 实验性提示，无 FileHandle 回收警告。 |
| `python3 -m unittest discover -s tests -v` | 20 项通过，含合成包校验及 404 响应关闭检查。 |
| `npm run build` | Web 和 fnOS 两种 Vite 构建通过。模块图检查确认前端只从服务端目录引入纯实体校验和 rclone 字段定义。 |
| `node --test backup-lifecycle.test.mjs backup-service.test.mjs backup-packaging.test.mjs` | 合并最小服务文件清单后复测，7 项通过，12 项 Linux 专用检查跳过。 |
| `node scripts/check-source-processor-ui.mjs` | 通过。真实网关、SQLite、包加解密与状态切换，覆盖断线、重载、并发导入、草稿、脱敏、顺序、引用、归档上限及清除 S3 Session Token。引擎和共享授权使用替身。 |
| `node scripts/check-lan-discovery-ui.mjs --check` | 通过。限定 127.0.0.1/32，验证合成 SMB 响应、停止、预填和冲突重试。 |

下列 7 个脚本各运行 HTTP、HTTPS 两次，共 14 次通过。覆盖配置与恢复、后台运行和历史记录、清理警告、版本冲突、界面宽度、Remote 表单、四种配置来源、目录浏览及连接测试。文件操作及网络后端为受控替身。

```sh
for check in standalone-ui browser ui-parity remote-form-ui rclone-imports remote-directory-picker rclone-connection-ui; do
  node "scripts/check-$check.mjs"
  node "scripts/check-$check.mjs" --https
done
```

`backup-acceptance.test.mjs` 使用真实配置导出、下载、校验及新安装替换流程，模拟引擎和文件操作。验证错误口令和篡改被拒绝，导入后计划暂停、同代次继续增量、三个恢复点内容逐一匹配。此结果不证明 Linux 引擎或实际存储可用。

补充回归用相同 ID、版本和代次的配置分支模拟窗口完全错过维护期。HTTP 检查旧编辑、执行、启用计划、延迟请求体和已排队的操作。浏览器检查旧执行确认、定时设置、跨实例并行 GET、任务与并发草稿、放弃后直接重开，以及原实例的导入重试。真实每秒 Cron 在 Remote 缺失和草稿两种情形下均留下失败记录。文件保留覆盖时钟回拨、时间相同和预览缺失本次文件。

最终代码提交 `8659601155e78d78f357b3ae0edab975efe97e96` 完成独立复验：上述完整 Node 测试、Python 测试、双构建和全部 16 次浏览器检查均退出 0。最后一轮浏览器检查还覆盖“写入已成功、随后读取设置失败”时关闭已提交表单，避免重复创建任务或执行，以及放弃旧实例草稿后新建操作绑定当前实例。最终定向审查没有未解决的 Critical 或 Important 项。

## 保留的轻微问题

- 并发数设置写入成功后，如果读取设置失败，保存按钮可能仍可用，直到刷新；再次提交相同值是幂等操作，不会重复创建任务或运行。实例条件仍阻止旧实例写入。
- 固定 Node.js 22 运行栈仍输出 SQLite 和 MockTimers 实验性提示；未全局隐藏警告。此前的 FileHandle 回收警告、源路径错误泄露、空筛选和侧栏排版问题均已解决，WebDAV TLS 负向断言也已收紧为精确错误码。

`backup-file-transport.test.mjs` 通过受控命令行替身运行远端配置包验收逻辑，验证两次上传和发布、列举、读取、解密、选择性删除以及无关文件保留。此项没有运行真正的 rclone 或 S3 服务。

审计未发现旧数据库转换、旧实体读取或旧日程适配。个人配置导入的 `legacy` 标识指用户 HOME 下另一条固定 rclone 配置路径。HTTP Upgrade 拒绝与 fnOS 生命周期钩子均保留。Docker 构建上下文可读测试夹具，生产运行时和 FPK 仅收集非测试的 `backup-*.mjs`，并打包 `db-publish`。新增制品检查在 Linux 运行时直接导入模块并校验原生工具权限。

## 未运行的 Linux 验收

本机没有 duplicity 或 rclone 命令。`docker info` 无法连接 `~/.colima/rfb-p0/docker.sock`，`colima list` 唯一配置为 Stopped、aarch64。未启动、重配或重建虚拟机。以下每一项均待验证。

| 入口 | 未运行的范围 |
| --- | --- |
| `docker/check.sh` 中的 Node 和 Python 测试 | Linux 进程树监管和探测恢复，服务 PID、日志权限与卸载，描述符固定、跨文件系统恢复、原生发布及 ACL 等平台用例。 |
| `scripts/check-real-engine.mjs` | 本地全量、增量、指定点恢复、校验和、不覆盖、加密代次、恢复点消失和损坏链拒绝。 |
| `scripts/check-real-config.mjs` | 实际 GPG 备份与增量，独立加密导出、导入到无缓存的新安装，继续增量并恢复导入前两个点及导入后新点。 |
| `scripts/check-real-rclone.mjs`、`scripts/check-real-directory-browser.mjs` | SFTP 密钥固定、历史 Remote、凭据轮换、重启、原生 SFTP、真实 SFTP/S3/WebDAV 目录浏览，以及回环 S3 上两份独立加密配置包的上传、移动发布、列举、读取解密和清理。 |
| `docker/check-retention.mjs` | 实际多链、年龄和数量策略、旧点恢复、预览失效、自动清理与重启。 |
| `bash docker/check-protocols.sh` | rclone 多文件 S3 连续两次仅全量及路径还原、SMB 目录、S3/WebDAV 目录、原生 HTTPS WebDAV、连接失败及原生 WebDAV 的 `cli_tls_failed` 分类。新增 S3 独立包验收同时核对只删除旧包及保留无关文件。 |
| `bash docker/check-runtime.sh` | 生产制品、非 root 挂载授权、真实计划、运行记录、不覆盖、容器重建后恢复。 |
| [fnOS 手动工作流](../../.github/workflows/check.yml) | 隔离 Linux root 服务准备与个人配置读取、非空私有根拒绝、运行时构建、真实 FPK 打包、提取后制品与引擎及浏览器复验。 |

使用 [README 的 Linux 构建步骤](../../README.md#开发测试与发布) 准备两个 linux/amd64 镜像后运行 `bash docker/check.sh`。fnOS 服务准备脚本会创建临时系统用户及应用映射，仅适合隔离测试环境。

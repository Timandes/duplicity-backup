# 来源、处理器、目标与配置接管验证

后续已完成真实 Linux、两个 Node 版本及实际 FPK 解包验收，包含两代仓库导入后继续增量与五点恢复。最终结果见 [Linux 配置接管验收](2027-01-01-config-takeover-linux.md)；下文保留首轮本地验证过程。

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

## 与最新主干的整合

用户授权提交、合并主干并推送时，主干已推进到 `845e3a4`，包含 crypt、alias、union、combine 组合 Remote 和依赖图。整合提交 `e701111` 同时保留两边功能：Target 引用最外层 Remote，代次及就绪缓存保存完整依赖闭包；历史只轮换同一连接叶子的登录凭据，保留旧 crypt 密码、盐和拓扑；实时目录包含草稿，仍与历史缓存独立导出、导入。所有闭包内 SSH 主机密钥均物化到私有文件。普通编辑在提交 INI 前预检历史闭包上限。

新增配置接管回归验证实时未就绪组合配置与两个历史 crypt 代次分别往返，新安装导入后可以读取旧代次，且新备份仍被当前未就绪配置阻止。统一原始字段校验，并保留原先对无效 Unicode 的拒绝。主干旧 DTO、迁移以及修复预存损坏数据库的测试没有作为兼容路径带回；新模型继续拒绝旧格式和损坏快照。

本次合并结果的完整 Node 测试为 **452 项，387 通过、65 项平台/制品检查跳过，0 失败、取消或待办**。Python 20 项、Web/fnOS 双构建及上述完整 16 次浏览器检查均通过，浏览器覆盖组合模板、依赖选择、依赖图、间接目标影响和历史恢复。文件传输测试曾在并行负载下先于夹具启动到达 500 ms 期限；现明确等待夹具启动并给实际超时检查 5 秒期限，生产超时逻辑没有改变。完整复验已通过。

这些是本次整合的结果，不能用主干此前的 Linux、协议或 FPK 验收替代。当前 Docker socket 无法连接，未启动或修改虚拟机，本次仍未运行以下实际平台验收。

合并解决方案的独立审查未发现 Critical 或 Important 问题；审查者另行运行 153 项定向测试，152 通过、1 项 Linux 检查跳过，并验证多层文件传输闭包和两个 SSH 主机密钥。其发现 FPK 工作流漏掉原有 `check-payload` 步骤，现已恢复并增加顺序断言；工作流仍会在解包后、运行引擎前检查原生工具执行权限、UI 和测试夹具隔离。

`backup-file-transport.test.mjs` 通过受控命令行替身运行远端配置包验收逻辑，验证两次上传和发布、列举、读取、解密、选择性删除以及无关文件保留。此项没有运行真正的 rclone 或 S3 服务。

审计未发现旧数据库转换、旧实体读取或旧日程适配。个人配置导入的 `legacy` 标识指用户 HOME 下另一条固定 rclone 配置路径。HTTP Upgrade 拒绝与 fnOS 生命周期钩子均保留。Docker 构建上下文可读测试夹具，生产运行时和 FPK 仅收集非测试的 `backup-*.mjs`，并打包 `db-publish`。新增制品检查在 Linux 运行时直接导入模块并校验原生工具权限。

## 首轮未运行的 Linux 验收（后续已补跑）

首轮本机没有 duplicity 或 rclone 命令，Docker socket 无法连接，当时未启动或重建虚拟机。以下是当时的待验清单；本次后续真实执行结果及条件跳过原因见 [最终验收记录](2027-01-01-config-takeover-linux.md)。

| 入口 | 未运行的范围 |
| --- | --- |
| `docker/check.sh` 中的 Node 和 Python 测试 | Linux 进程树监管和探测恢复，服务 PID、日志权限与卸载，描述符固定、跨文件系统恢复、原生发布及 ACL 等平台用例。 |
| `scripts/check-real-engine.mjs` | 本地全量、增量、指定点恢复、校验和、不覆盖、加密代次、恢复点消失和损坏链拒绝。 |
| `scripts/check-real-config.mjs` | 实际 GPG 两代备份与增量，独立加密导出、导入到无缓存的新安装，继续当前代次增量，恢复旧代次两个点及当前代次三个点。 |
| `scripts/check-real-rclone.mjs`、`scripts/check-real-directory-browser.mjs` | SFTP 密钥固定、历史 Remote、凭据轮换、重启、原生 SFTP、真实 SFTP/S3/WebDAV 目录浏览，以及回环 S3 上两份独立加密配置包的上传、移动发布、列举、读取解密和清理。 |
| `docker/check-retention.mjs` | 实际多链、年龄和数量策略、旧点恢复、预览失效、自动清理与重启。 |
| `bash docker/check-protocols.sh` | rclone 多文件 S3 连续两次仅全量及路径还原、SMB 目录、S3/WebDAV 目录、原生 HTTPS WebDAV、连接失败及原生 WebDAV 的 `cli_tls_failed` 分类。新增 S3 独立包验收同时核对只删除旧包及保留无关文件。 |
| `bash docker/check-runtime.sh` | 生产制品、非 root 挂载授权、真实计划、运行记录、不覆盖、容器重建后恢复。 |
| [fnOS 手动工作流](../../.github/workflows/check.yml) | 隔离 Linux root 服务准备与个人配置读取、非空私有根拒绝、运行时构建、真实 FPK 打包、提取后制品与引擎及浏览器复验。 |

使用 [README 的 Linux 构建步骤](../../README.md#开发测试与发布) 准备两个 linux/amd64 镜像后运行 `bash docker/check.sh`。fnOS 服务准备脚本会创建临时系统用户及应用映射，仅适合隔离测试环境。

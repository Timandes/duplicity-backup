# 直接读取与流式执行验收

分支：`feature/task-execution-plan`；基线：`c823560`。用户已确认允许 Duplicity 必要临时分卷和签名缓存，禁止应用层来源复制和中间产物，随后授权持续实施直到完成。

## 交付行为

Task 通过 `compileExecutionPlan` 组合来源、处理器、目标的冻结定义；`executePlan` 绑定原始资源、流转换与最终目标。Duplicity 直接读取获授权的原目录，worker 的实际 stat/list/open/read 使用逐层 NOFOLLOW 描述符访问和应用授权通道。流式 JSON/base64、gzip 和 DBPK v1 加密不落地节点间文件。新目录恢复和复制只写目标盘最终对象，再通过原生同盘无覆盖重命名发布。

保留既有 JSON 与 DBPK v1 格式；配置控制数据仍受原有 64 MiB 限制。普通用户文件不受该配置包限制。远端未知长度上传先查询 `PutStream`，不支持时不读取来源，不允许 rclone 回退到本地完整暂存。远端新版本使用 `db2` 单数据对象和零字节完成标记：读回校验通过后才写标记，没有 moveto/copyto，也不因后端 Move 能力声明而冒险再复制。没有有效标记、大小或摘要不匹配的对象不进入版本列表。继续读取旧 `db1` 文件；两种格式按完成时间统一排序和保留。新远端版本需要本版或更新版本读取。

旧暂存 Duplicity 代次缺少 `executionVersion`。升级时为当前备份任务建立一次 `executionVersion: 2` 新代次，第一次重新全量；旧仓库、代次与恢复入口保留。该可选字段继续使用 schema 3 JSON 存储，没有新增数据库表；新数据须由本版或更新版本读取，原配置包仍可导入。

当前原生 Duplicity 只接受单目录且根挂载。多来源逻辑挂载用于流式归档；需要物理目录视图或先落地恢复树的组合明确返回 `execution_capability_unavailable`，不静默复制或改变仓库布局。

## 自动验证

| 环境/命令 | 结果 |
| --- | --- |
| macOS Node 22.23.3，`npm test` | 491 项，421 通过、70 条件跳过，0 失败 |
| 非 root Linux ARM64 Node 22.24.0，`node --test --test-concurrency=1` | 497 项，489 通过、8 条件跳过，0 失败 |
| macOS `python3 -m unittest discover -s tests -v` | 23 项，20 通过、3 Linux 条件跳过 |
| Linux Python 3.11，同上 | 23 项通过，0 跳过 |
| `npm run build` | 普通及 fnOS 两次 Vite 构建通过 |
| `scripts/check-source-processor-ui.mjs` | 实际浏览器配置导出/导入、来源/链、恢复、草稿、保留与移动布局通过 |
| `scripts/check-standalone-ui.mjs` | HTTP 后台执行、设置、计划、恢复任务、导入与宽度/草稿通过 |
| `scripts/check-execution-plan-ui.mjs` | 桌面/390px 计划预览、参数、凭据脱敏、不支持组合、无 CLI 执行通过 |

Linux 环境为本任务专用临时容器，不访问个人数据。Duplicity 3.2.2 使用官方 ARM64 cp311 wheel，复用产品同一 `gui_worker.py`、`direct_source.py` 与原生监管/发布源码。本轮复用缓存的 rclone 1.76.1 ARM64 可执行文件，实测 SHA-256 `80f1eda994a7488173c699743d6cfdb03b163ebd7ca39bb782cf0bd2bec889c0`。首轮记录的 `3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698` 未区分发行包与可执行文件，不能作为当前可执行文件摘要；本轮官方摘要列表请求返回 HTTP 403，未重新核验发行来源。离线 Debian 包及 Linux Node 原生测试依赖分别按官方索引 SHA-256、package-lock SHA-512 核验。

没有将 ARM64 源码验收称为最终 amd64 Docker/FPK 的实际执行：本轮未构建/发布最终 amd64 镜像。新增验收已接入 Docker 检查和原有 CI 的源码/实际 FPK 阶段，FPK 工作流仅由 workflow_dispatch 手动触发，本轮没有触发。本轮 Python 制品检查验证了打包布局与摘要。

## 真实引擎闭环

- `scripts/check-real-engine.mjs`：全量、增量、早期/最新精确恢复点、SHA-256、删除、拒绝覆盖、加密新代次、旧链、恢复点消失、缺 manifest/卷均通过。
- `scripts/check-real-config.mjs`：不同口令两代仓库、认证配置包、新安装无缓存接管、继续增量、五个历史恢复点通过。
- `scripts/check-real-rclone.mjs`：真实本机回环 SFTP、原生 SFTP、独立连接检查、SSH 固定主机密钥、全量/增量、GPG、凭据轮换、端点历史、重启；alias/union/crypt/combine 的备份和摘要恢复通过。
- `scripts/check-direct-legacy.mjs`：先用旧暂存路径创建真实仓库，再导入不含 executionVersion 的旧配置；只迁移一次、旧 manifest 仍可恢复、旧仓库每个文件均保留，新代次开始直接全量。
- `scripts/check-direct-remote.mjs`：真实 SFTP 上两次 stdin 未知长度上传、PutStream 查询、完成后读回与旧配置包解码、精确保留清理均通过。实际 Task 不调用旧 `upload/copyto` 路径，operations 目录无内容产物。

## 大小不确定资源

`test-fixtures/stream-memory.mjs` 在 `--max-old-space-size=48` 下处理 100663296 字节（96 MiB）未知长度文件，经 JSON/base64 → gzip → AES-256-GCM → 解密 → 解压 → 流式解析后恢复相同字节数和摘要。最终复验最大 RSS 84360 KiB（首次验收 107648 KiB）；RSS 包含 V8 之外的标准 scrypt 工作内存，不能与 JS 堆上限混为一谈。另有暂停消费者测试，证明不会提前读取完整文件。

`check-direct-execution.mjs` 在 16 MiB tmpfs 应用工作盘中处理 32 MiB 原始只读文件及只读来源目录，真实完成全量、增量、直接恢复。manifest 保存原始 canonical source，应用 operations 无内容文件。测试随后加入指向来源外部的链接，强制全量失败为 `unsafe_path`，之前仓库所有文件仍存在。实际结果：

```json
{"sourceBytes":33554432,"workingDiskAvailableBefore":16777216,"sourceLargerThanWorkingDisk":true,"nativeBackups":3,"applicationIntermediateFiles":0,"symlinkRejected":true}
```

其中 nativeBackups 包括两次成功和一次预期拒绝的尝试。测试中发现恢复阶段默认按 200 MiB 分卷估算临时空间；已通过 RED→GREEN 回归修复，恢复命令使用冻结代次的实际分卷大小。未关闭临时空间或目标余量保护。

## 安全和错误验证

原目录/子目录替换、链接、硬链接、特殊文件、权限撤回、授权目录重映射、源/目标嵌套、终止与超时、后端无 PutStream、源失败和目标失败均有覆盖。目录最终输出在 umask 0177 下也可正确完成；只 chmod 本次新建的私有输出，不修改来源或既有目标。

成功回执仍在目标确认后产生，随后才进行保留清理。恢复、目录复制和独立文件发布无第二次完整复制；失败结果不发布为完整，也不触发删除旧链。预览使用现有管理员、同源、CSRF、配置实例和版本保护，只显示脱敏参数。

## 范围与审阅

代码、脚本、文档只在独立 feature worktree。没有启动生产 NAS 任务、修改原备份脚本、合并主干、推送、部署或发布。整分支独立审阅已完成；重要发现已在一次修正中解决，并完成最终回归。上述为首轮审阅。用户随后显式请求的追加独立审阅、两项发现及修正见 [追加代码审阅](2027-01-02-requested-code-review.md)。


## 最终审阅修正

独立审阅覆盖 `c823560..405872b`，以下重要问题均先用回归测试复现，再修正：

| 发现 | 最终行为与证据 |
| --- | --- |
| Duplicity 可能把来源目录/文件 EIO 当作可跳过项目 | Python 的 list/read/readinto 将 I/O 错误升级为 fatal；注入 EIO 测试证明不会被当作空目录或省略文件 |
| CLI 退出 0 仍可能漏掉恢复文件 | worker 对备份/恢复的数据丢失警告 8/9/10/12/13 立即失败，Node 也拒绝对应机器日志；恢复显式加 --no-restore-ownership |
| 已打开文件的父目录被移到授权树之外 | Node 每块和结束时重新读取文件 FD 的真实路径，与原始预期路径及当前授权逐项核对；Linux 移动后第二块读取被拒绝 |
| 深层/共享 mountPath 缺少祖先目录条目 | 只按绑定路径生成、去重有限的祖先目录；旧 JSON 解包器成功读取 nested/tree、docs/one、docs/two |
| 排队恢复使用过期的连接密码 | 获得仓库锁后重新刷新来源代次访问凭据；保留原仓库 ID、端点和 GPG 身份，排队轮换回归通过 |
| 直接恢复缺少最终目标空间保护 | 开始/结束检查输出盘，活动 CLI 监测目标父目录所在盘；余量不足不发布 |
| rclone moveto 可回退为完整复制 | 改成单数据对象与小完成标记；捕获的真实 argv 无第二次数据复制，SFTP 实测上传、读回、解码和精确保留通过 |
| 取消后的清理继承已中止信号 | 独立 10 秒清理上下文，只删除本次对象；清理不能确认时持久化 run.cleanup 告警并显示，提交应答丢失归类 publication_uncertain |
| 预览缺少实际参数 | Duplicity 与 rclone 共用参数生成器，gzip 共用 level 选项；测试逐项比较备份、历史恢复和远端文件预览与实际启动 argv |

测试另覆盖空远端数据对象、旧/新格式混合排序和分别删除、标记提交应答丢失、清理失败的持久化运行记录。发布完成后才 checkpoint；任何失败不得触发旧备份的保留删除。普通并发内容改写仍没有文件系统快照保证；读取中的目录移出授权根会失败。Duplicity 对宽目录的名称排序和引擎签名内存不属于应用内容暂存，本记录不承诺任意目录结构都保持固定 RSS。

## 实施取舍记录

1. 按用户“继续。直到完成。”持续实施已确认方案，不增加逐项确认；如范围判断有误，代价是实现需要在保留的 feature 分支调整。
2. 保留 JSON/base64 与 DBPK v1 格式，通过流式编解码维持兼容；代价是继续承担旧格式编码开销和解析约束。
3. 旧暂存 Duplicity 任务只建立一次新的直接执行代次，保留旧仓库和恢复入口；代价是升级后首次需要重新全量及相应空间。
4. 保留 feature 分支和项目内 worktree，不自动集成；代价是主干和生产尚未获得这些改动。
5. 远端改为一个 db2 数据对象和小完成标记，保留 db1 读取；代价是新远端版本需要本版或更新应用。
6. 数据丢失警告使备份/恢复失败，恢复不设置原所有权；代价是更保守的失败行为及不保留 uid/gid，符合原有元数据承诺。
7. 不把普通源内容并发改写包装成快照保证；代价是应用备份可能包含不同读取时刻的内容，需要一致快照时仍须外部快照来源。
8. ARM64 实测只证明同源实现，不能充当最终 amd64 制品验收；代价是发布前仍需原生 amd64 Docker/手动 FPK 流程。文档将“正常推送运行 FPK”纠正为手动触发，避免高估证据。

没有延期的小问题；最终 amd64 制品与部署属于尚未授权的后续集成。所有规格、计划和实现验收资料保存在项目内。

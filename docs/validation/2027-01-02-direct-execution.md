# 直接读取与流式执行验收

分支：`feature/task-execution-plan`；基线：`c823560`。用户已确认允许 Duplicity 必要临时分卷和签名缓存，禁止应用层来源复制和中间产物，随后授权持续实施直到完成。

## 交付行为

Task 通过 `compileExecutionPlan` 组合来源、处理器、目标的冻结定义；`executePlan` 绑定原始资源、流转换与最终目标。Duplicity 直接读取获授权的原目录，worker 的实际 stat/list/open/read 使用逐层 NOFOLLOW 描述符访问和应用授权通道。流式 JSON/base64、gzip 和 DBPK v1 加密不落地节点间文件。新目录恢复和复制只写目标盘最终对象，再通过原生同盘无覆盖重命名发布。

保留既有 JSON 与 DBPK v1 格式；配置控制数据仍受原有 64 MiB 限制。普通用户文件不受该配置包限制。远端未知长度上传先查询 `PutStream`，不支持时不读取来源，不允许 rclone 回退到本地完整暂存。

旧暂存 Duplicity 代次缺少 `executionVersion`。升级时为当前备份任务建立一次 `executionVersion: 2` 新代次，第一次重新全量；旧仓库、代次与恢复入口保留。该可选字段继续使用 schema 3 JSON 存储，没有新增数据库表；新数据须由本版或更新版本读取，原配置包仍可导入。

当前原生 Duplicity 只接受单目录且根挂载。多来源逻辑挂载用于流式归档；需要物理目录视图或先落地恢复树的组合明确返回 `execution_capability_unavailable`，不静默复制或改变仓库布局。

## 自动验证

| 环境/命令 | 结果 |
| --- | --- |
| macOS Node 22.23.3，`npm test` | 479 项，411 通过、68 条件跳过，0 失败 |
| 非 root Linux ARM64 Node 22.24.0，`node --test --test-concurrency=1` | 485 项，477 通过、8 条件跳过，0 失败 |
| macOS `python3 -m unittest discover -s tests -v` | 22 项，20 通过、2 Linux 条件跳过 |
| Linux Python 3.11，同上 | 22 项通过，0 跳过 |
| `npm run build` | 普通及 fnOS 两次 Vite 构建通过 |
| `scripts/check-source-processor-ui.mjs` | 实际浏览器配置导出/导入、来源/链、恢复、草稿、保留与移动布局通过 |
| `scripts/check-standalone-ui.mjs` | HTTP 后台执行、设置、计划、恢复任务、导入与宽度/草稿通过 |
| `scripts/check-execution-plan-ui.mjs` | 桌面/390px 计划预览、参数、凭据脱敏、不支持组合、无 CLI 执行通过 |

Linux 环境为本任务专用临时容器，不访问个人数据。Duplicity 3.2.2 使用官方 ARM64 cp311 wheel，复用产品同一 `gui_worker.py`、`direct_source.py` 与原生监管/发布源码。rclone 1.76.1 ARM64 二进制按官方 SHA256SUMS 核验，SHA-256 `3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698`。离线 Debian 包及 Linux Node 原生测试依赖分别按官方索引 SHA-256、package-lock SHA-512 核验。

没有将 ARM64 源码验收称为最终 amd64 Docker/FPK 的实际执行：本轮未构建/发布最终 amd64 镜像。新增验收已接入 Docker 检查和原有 CI 的源码/实际 FPK 阶段，后者等待正常推送运行。本轮 Python 制品检查验证了打包布局与摘要。

## 真实引擎闭环

- `scripts/check-real-engine.mjs`：全量、增量、早期/最新精确恢复点、SHA-256、删除、拒绝覆盖、加密新代次、旧链、恢复点消失、缺 manifest/卷均通过。
- `scripts/check-real-config.mjs`：不同口令两代仓库、认证配置包、新安装无缓存接管、继续增量、五个历史恢复点通过。
- `scripts/check-real-rclone.mjs`：真实本机回环 SFTP、原生 SFTP、独立连接检查、SSH 固定主机密钥、全量/增量、GPG、凭据轮换、端点历史、重启；alias/union/crypt/combine 的备份和摘要恢复通过。
- `scripts/check-direct-legacy.mjs`：先用旧暂存路径创建真实仓库，再导入不含 executionVersion 的旧配置；只迁移一次、旧 manifest 仍可恢复、旧仓库每个文件均保留，新代次开始直接全量。
- `scripts/check-direct-remote.mjs`：真实 SFTP 上两次 stdin 未知长度上传、PutStream 查询、完成后读回与旧配置包解码、精确保留清理均通过。实际 Task 不调用旧 `upload/copyto` 路径，operations 目录无内容产物。

## 大小不确定资源

`test-fixtures/stream-memory.mjs` 在 `--max-old-space-size=48` 下处理 100663296 字节（96 MiB）未知长度文件，经 JSON/base64 → gzip → AES-256-GCM → 解密 → 解压 → 流式解析后恢复相同字节数和摘要。实测最大 RSS 107648 KiB；RSS 包含 V8 之外的标准 scrypt 工作内存，不能与 JS 堆上限混为一谈。另有暂停消费者测试，证明不会提前读取完整文件。

`check-direct-execution.mjs` 在 16 MiB tmpfs 应用工作盘中处理 32 MiB 原始只读文件及只读来源目录，真实完成全量、增量、直接恢复。manifest 保存原始 canonical source，应用 operations 无内容文件。测试随后加入指向来源外部的链接，强制全量失败为 `unsafe_path`，之前仓库所有文件仍存在。实际结果：

```json
{"sourceBytes":33554432,"workingDiskAvailableBefore":16777216,"sourceLargerThanWorkingDisk":true,"nativeBackups":3,"applicationIntermediateFiles":0,"symlinkRejected":true}
```

其中 nativeBackups 包括两次成功和一次预期拒绝的尝试。测试中发现恢复阶段默认按 200 MiB 分卷估算临时空间；已通过 RED→GREEN 回归修复，恢复命令使用冻结代次的实际分卷大小。未关闭临时空间或目标余量保护。

## 安全和错误验证

原目录/子目录替换、链接、硬链接、特殊文件、权限撤回、授权目录重映射、源/目标嵌套、终止与超时、后端无 PutStream、源失败和目标失败均有覆盖。目录最终输出在 umask 0177 下也可正确完成；只 chmod 本次新建的私有输出，不修改来源或既有目标。

成功回执仍在目标确认后产生，随后才进行保留清理。恢复、目录复制和独立文件发布无第二次完整复制；失败结果不发布为完整，也不触发删除旧链。预览使用现有管理员、同源、CSRF、配置实例和版本保护，只显示脱敏参数。

## 范围与审阅

代码、脚本、文档只在独立 feature worktree。没有启动生产 NAS 任务、修改原备份脚本、合并主干、推送、部署或发布。整分支独立审阅进行中；审阅结果与修复将补充在这里。

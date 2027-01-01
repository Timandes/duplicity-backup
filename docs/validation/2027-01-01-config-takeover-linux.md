# 配置接管的真实 Linux 与 FPK 验收

2027-01-01，验收代码提交 `84da96b20463592f92d2a85231e894d02ca8c35b`。使用隔离 GitHub Actions 原生 amd64 Linux、临时共享目录及合成凭据，未访问或修改真实 NAS、云账户与业务备份。

## 结论

导入独立加密配置包后，新安装可以继续当前代次的增量备份，也可以用历史代次原来的 GPG 口令恢复导入前的恢复点。Docker、两个 Node 版本的源码和两个实际 FPK 解包环境合计完成 **5 次配置接管、25 次恢复**，全部逐字节比对成功。

| 代次 | 导出前 | 导入新安装后 | 恢复验证 |
| --- | --- | --- | --- |
| A，原 GPG 口令 | 全量 → 增量 | 保留原代次及两个原恢复点 | 2 个点全部恢复，内容匹配 |
| B，修改 Processor 的 GPG 口令产生 | 全量 → 增量 | 保持同一代次 ID、两个原点 ID，追加一个 **增量** | 3 个点全部恢复，内容匹配 |

新安装的 state、temp 和 engine/cache 使用全新路径，不拷贝原安装的状态或缓存；原 workflow 在导入前关闭。新安装仅接收共享授权、仓库与下载的加密包，第一次备份操作先于恢复点查询。场景同时核对错误口令和篡改被拒绝、导入计划暂停、旧 Run 不导入、就绪及草稿 Remote 分别保留。完整代次 ID、点 ID、类型、字节数和 SHA-256 见 [机器可读证据](2027-01-01-config-takeover-linux.json)。

## 已完成的运行

| 环境 | 结果 | 原始运行 |
| --- | --- | --- |
| Ubuntu 24.04，原生 amd64 Docker | Linux 459 项：454 通过、5 条件跳过、0 失败；Python 20 通过；完整真实引擎、协议、生产容器重建、HTTP/HTTPS 浏览器通过 | [Docker / GHCR](https://github.com/Timandes/duplicity-backup/actions/runs/53159997021/job/164618465865) |
| Ubuntu 22.04，Node 22.24.0 | Linux 459 项：455 通过、4 条件跳过、0 失败；Python 20 通过；源码及实际 FPK 解包后的真实接管、历史恢复、rclone、目录浏览及 HTTP/HTTPS 通过；包内模块检查 5/5 | [Node 22](https://github.com/Timandes/duplicity-backup/actions/runs/53160052883/job/164618341659) |
| Ubuntu 22.04，Node 22.13.0 | 与上一行相同，双版本 FPK 工作流全绿 | [Node 22.13.0](https://github.com/Timandes/duplicity-backup/actions/runs/53160052883/job/164618342039) |

Docker 跳过项为 3 项非 Linux 边界测试及 2 项容器不允许合成 bind mount 的测试；这两个 bind mount 用例在 FPK 源码环境正常执行。FPK 源码的 4 项跳过为 3 项非 Linux 边界测试和此时尚不存在的包内模块检查，后者在实际解包后 5/5 通过。因此跳过不代表配置接管、历史恢复或增量未运行。

实际工具为锁定 Duplicity 3.2.2、rclone 1.76.1 和 GPG，所有依赖先验证锁定摘要。实际 FPK 由锁定官方 fnpack 生成、提取并检查执行权限、UI、模块依赖及测试夹具隔离；FPK 是未签名测试制品，本次没有安装到 NAS。

完整 Docker 验收还包括：S3/SMB/HTTPS WebDAV/SFTP、alias/crypt/union/combine、历史位置和旧 crypt 密码/盐、远端独立加密配置包的读取及选择性保留、多文件仅全量、年龄/数量保留、不覆盖、失效预览、TLS 拒绝、计划执行、非 root 授权及容器重建后的旧点恢复。

## 本次发现并修复的问题

1. Docker 上下文缺少测试读取的工作流文件；现仅放行 `.github/workflows/check.yml`。测试阶段的暂存服务缺少依赖；仅在 test stage 挂接已经安装的 `node_modules`，生产使用自己的依赖层。
2. 无回执恢复扫描原先读取全部同 UID 进程的完整身份，遇到无关 non-dumpable 进程会因 `/proc/.../exe` 的 EACCES 阻断。现先按 cmdline 筛选 helper 候选，再执行原来的完整身份校验；回执与终止流程的校验保留。真实 Linux 回归先失败、修复后通过，并确认无关进程仍存活。
3. 下载文件等长改写可能与发布共享同一个 ctime tick。现保存发布时的内容摘要，下载前从固定 FD 校验大小及 SHA-256，保持返回 FD 的读取位置；错误、到期和已撤销令牌均关闭 FD 并拒绝。粗粒度时间戳回归先失败、修复后通过。

`beeb3b6` 主干首轮 CI 失败，`c5feb8d` 的 FPK 首轮失败及被新提交取代的 Docker 取消运行均未计作通过。上表只记录修复后 `84da96b` 的完整成功运行。相关修复已独立审查，无未解决的 Critical 或 Important。

本地 Mac 复验为 453 项、387 通过、66 条件跳过；另在现有 ARM64 Linux 隔离容器中复现并验证了 `/proc` 修复。本地已有 Colima 成功启动；完整 x86 开发 VM 的 SSH 未握手成功，因此最终 amd64 验收使用上表原生云端环境，未重建本机虚拟机或磁盘。

## 重跑

```sh
node docker/prepare.mjs
docker build --platform linux/amd64 -f docker/Dockerfile --target test -t duplicity-backup:test .
docker build --platform linux/amd64 -f docker/Dockerfile -t duplicity-backup:local .
bash docker/check.sh
```

单独重点场景：

```sh
docker run --rm --init -e DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker \
  duplicity-backup:test node scripts/check-real-config.mjs
```

FPK 使用 [手动工作流](../../.github/workflows/check.yml)，其提取后检查显式设置 `DB_MODULE_ROOT` 与 `DB_CLI`，实际加载 FPK 中的服务和 worker。

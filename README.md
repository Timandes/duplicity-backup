# Duplicity Backup

独立运行的 Duplicity 文件备份图形应用。产品流程参考 [proxmox-backup](https://github.com/Timandes/proxmox-backup)，目标与引擎继承 [fnos-duplicity-backup](https://github.com/Timandes/fnos-duplicity-backup) 最新个人配置导入分支。支持手动/定时备份、独立恢复任务、完整链保留和应用持久 rclone 配置。

本项目独立测试与发布；业务代码保持原相对路径，成熟后回移植 fnOS。首版镜像版本 **0.1.0**，架构 **linux/amd64**。源码继承的 fnOS 打包版本仍为 0.1.12，镜像版本记录在 [docker/version.json](docker/version.json)。

## 启动

运行镜像需要 Docker、Compose 和现有来源目录；首次本地构建还需要 Node.js 22.13+ 与 Python 3，以准备和校验锁定依赖。先按实际运行身份准备三个独立目录：

```sh
sudo install -d -o 1000 -g 1000 -m 0700 /srv/duplicity-backup/data
sudo install -d -o 1000 -g 1000 -m 0755 /srv/duplicity-backup/restore /srv/duplicity-backup/repository
cp .env.example .env
```

在 `.env` 填写来源、恢复、本地仓库和数据路径，再启动本地构建的镜像：

```sh
bash docker/build.sh -t duplicity-backup:local
docker compose --env-file .env -f docker/compose.yaml up -d
```

访问 [http://127.0.0.1:4173/app/duplicity-backup/](http://127.0.0.1:4173/app/duplicity-backup/)。默认仅监听宿主回环地址；远程部署可修改 `DB_BIND_ADDRESS`。**访问入口即可管理全部备份和凭据**，应用没有内置账号系统；登录和 HTTPS 可由部署环境的反向代理提供。

镜像发布后可把 `DB_IMAGE` 改为自己的 `ghcr.io/<owner>/<repo>:0.1.0`。本地实现不代表远端仓库、公开镜像或 Release 已创建。

## 使用

1. 在“备份目标”保存本地、原生 S3/SFTP/HTTPS WebDAV 或 rclone 目标。
2. 创建备份任务：来源 → 目标 → 确认。唯一来源/目标自动选中，名称可留空，默认备份共享根目录。
3. 立即备份后，在运行记录查看最终结果。受理后在后台继续，关闭浏览器不取消执行。
4. 在任务详情设置计划、超时、重叠策略及保留规则。
5. 在恢复点页选择当前或历史代次，创建独立恢复任务，再执行恢复。只恢复到尚不存在的新目录，拒绝覆盖。

### 目录与权限

| 容器目录 | 用途 |
| --- | --- |
| `/data` | 私有 SQLite、凭据、rclone、历史、运行状态和暂存，须由运行 UID 持有并可写 |
| `/shares/source` | 来源，只读挂载即可 |
| `/shares/restore` | 恢复目标，须可写 |
| `/shares/repository` | 可选本地备份仓库，须可写 |

`/shares/<名称>` 的实际目录挂载自动出现在界面，不需要 fnOS 或授权 JSON。运行用户使用数字 UID/GID，目录权限由部署者设置；应用不会递归修改用户数据属主。`/data`、来源、恢复和本地仓库必须独立，不允许父子或别名重叠。Compose 不自动创建拼错的宿主路径。

来源会暂存后备份，不是文件系统一致性快照。沿用来源项目的链接、硬链接和特殊文件拒绝规则；不承诺 ACL、所有者及完整元数据保真。暂存和恢复需要额外磁盘空间，空间检查不是配额。来源被撤回或丢失后仍可读取远端点并恢复到其他可写目录。

### 目标、加密与 rclone

- 本地仓库按 `tasks/<任务UUID>/generations/<代次UUID>` 隔离，不同任务不会混写备份链。
- 原生目标接受 `s3://bucket/path`、`sftp://host/path`、`webdavs://host/path`。凭据独立填写；SFTP 必须核对 known_hosts，TLS/SSH 不能跳过身份验证。
- rclone 目标引用应用的持久 `rclone.conf`。支持 S3、SFTP、WebDAV、SMB、crypt、alias、union、combine 的受控字段；可创建、编辑、删除 Remote，或上传/粘贴/从挂载目录复制导入已有明文配置。
- 导入窗口的「局域网发现」可发现 SMB 服务器，选择设备后补充账号保存 Remote。点击开始后先通过 mDNS／WS-Discovery 自动发现约 5 秒，再完整扫描所填 IPv4 网段（/16 至 /32，默认 TCP 445，可改端口）；并发上限 64，单探测最多 2 秒。只验证 SMB 协议响应，不登录、不列共享、不执行备份。可以停止或重新扫描；当前轮和上轮结果保留在应用内存中，浏览器刷新可恢复，应用重启后清空。
- 扫描从应用所在 NAS／容器发起。bridge 部署可设置 `DB_LAN_CIDR=192.168.1.0/24` 提供默认网段，未设置则在界面填写；不会将 Docker 内部网关网段当作 LAN。组播在 bridge 中可能不可达，仍继续单播网段扫描。
- 如需 Linux 宿主网关网段自动识别及 LAN 服务公告，可改用独立示例 `docker/compose.host-network.yaml`（与默认 Compose 二选一）。该模式保留非 root 和原目录授权，以 `DB_PORT` 设置实际监听端口，无端口映射；`DB_BIND_ADDRESS` 仍默认 `127.0.0.1`，需要从可信网络访问时按原部署方式设置具体监听地址。默认网段来自最低 metric 路由及接口真实掩码，`DB_LAN_CIDR` 可覆盖。发现不支持 SMB1、IPv6 和全端口枚举；组播不可达或服务器仅支持未提供的协商版本可能无法被发现，仍可手工创建 Remote。
- 新建 Remote 保留原四种连接表单；组合 Remote 从“导入 rclone 配置 → 粘贴文本”的 crypt、alias、union、combine 模板或已有配置导入，仍在原侧栏编辑。导入来源 Tab 保持不变，必要依赖会明确勾选并计入导入数量；可复用已保存的依赖。
- “Remote 依赖图”显示引用方 → 被引用方，可搜索、缩放、查看直接/反向引用及间接关联目标。循环、缺失依赖会阻止执行，被其他 Remote 或 Target 引用时不能删除，不级联删除。
- Target 继续只选一个 Remote 和逻辑路径。引用仅保存在 rclone 原生配置字段，不增加数据库表或关系持久化；执行和历史恢复使用完整配置链的冻结快照。底层位置、映射或 crypt 密码/盐变化会建立新代次；普通连接凭据按同名底层连接匹配刷新，旧 crypt 密码/盐保留。combine 的备份路径应选择其映射子目录。
- 新建、编辑 rclone 目标时，“远端路径”既能手填，也能点击“浏览…”逐层选择已有目录；选择后仍可修改，取消保留原值。尚不存在的路径继续手填，不提供新建远端目录。浏览复用所选 Remote，根目录回填为空路径；只有指定共享/bucket 权限时，可先填已知子路径再浏览。
- 目录浏览每次最多 30 秒、2,000 个直接子目录和 2 MiB 输出，最多同时进行 2 次；失败或超限不会当作空目录。S3 仅展示已有对象形成的目录前缀，不提供不存在的空前缀选择。浏览不会保存目标或执行备份。
- Remote 的“配置检查通过”只表示本地字段检查通过。可在 Remote 详情单独点击“测试连接”，无需创建目标或任务；路径留空（或单独填写 `/`）测试该 Remote 默认根位置，也可填写 `bucket/prefix`、`share/folder` 等相对路径。测试只列举一层目录，最多 30 秒；成功仅证明本次可读取目录，不保证写入权限或 S3 前缀已有对象。修改路径或配置后清除旧结果，关闭测试面板会取消请求。
- 导入先脱敏预览、选择条目，同名替换必须确认；源文件不改写、不持续同步。Docker 隐藏 fnOS 个人 HOME 自动发现入口，不扫描宿主 HOME。
- 不支持的后端、外部命令、任意本地文件引用和 OAuth 向导不会被静默当作有效配置使用。SFTP 固定禁用远端 shell/哈希探测。
- 高级备份默认：压缩开启、卷大小 200 MiB、全量周期 1W、加密关闭。可启用 GPG 口令加密和 D/W/M/Y 周期；立即备份可强制全量。
- 目录模式 0700、数据库/配置 0600；秘密不回显、不存浏览器、不放入命令行参数。这不属于静态加密；rclone obscure 也可还原。请保护并备份整个 `/data`，另存加密口令。

来源、目标位置或内容选项变化创建新代次；旧位置和口令供历史恢复。只改名称、计划、执行设置或保留策略不创建代次。只轮换同一连接的密码保持仓库身份。恢复任务固定引用原代次，改当前目标不会使其漂移。

### 调度与后台执行

支持每日、每周、每月指定日/月底及五段/六段 Cron，使用 IANA 时区并预览未来执行。事件按浏览器本地时区显示；保存和恢复点标识使用 UTC。

定时并发默认 2，可设 1–8；同任务支持 skip/replace。同仓库操作互斥，不同代次可以并行。停止、replace 和超时等待子进程退出后才释放执行槽。默认超时 21600 秒，可在执行设置修改。

重启不补跑、不重试，中断记录保留；恢复任务再次执行时若目录已存在将失败。关闭计划不停止正在运行的执行。请求受理不代表成功，以运行记录的最终状态为准。

### 保留和清理

新旧任务默认保留全部。可选“保留最近 N 条完整链”或“按年龄清理旧链”，规则互斥。一条完整链＝一次全量及其后增量。

保留设置不立即删除。成功备份确认新恢复点并持久记录检查点后，使用 Duplicity 原生规则清理当前代次。清理失败或结果不确定时，仍保留备份成功，显示警告，不自动重试。

“预览清理”只读，不保存、不删除；预览按完整链列出受影响点，支持翻页。确认时核对版本和远端集合，变化后必须重新预览。可以明确确认立即清理预览中的旧链；不能任意删除单个增量或活动链。年龄规则保留较新点仍依赖的链。

删除任务/运行记录不会删除远端备份。恢复任务引用其来源时拒绝删除源任务；历史代次引用目标时拒绝删除目标。删除任务会删除应用保存的代次、口令及历史，须自行保留恢复信息。

## 开发、测试与发布

```sh
npm ci
npm test
python3 -m unittest discover -s tests -v
npm run build
npm ci --prefix scripts/browser-tools
scripts/browser-tools/node_modules/.bin/playwright install chromium
node scripts/check-standalone-ui.mjs
node scripts/check-standalone-ui.mjs --https
```

`npm start` 仍是只读界面预览；完整文件操作使用 Linux 镜像。macOS 会跳过 Linux 专项，不能代替最终验收。Apple Silicon 需要完整 x86 Linux Docker 引擎，部分用户态仿真不支持原生进程监管。

```sh
node docker/prepare.mjs
docker build --platform linux/amd64 -f docker/Dockerfile --target test -t duplicity-backup:test .
docker build --platform linux/amd64 -f docker/Dockerfile -t duplicity-backup:local .
bash docker/check.sh
```

构建锁定 Duplicity 3.2.2 与官方 rclone 1.76.1，逐项核对 SHA-256；npm 制品按 package-lock 的 SHA-512 校验后离线安装。过期 Debian URL 仅在404时回退到固定官方 snapshot，仍要求原摘要。上下文白名单仅允许明确依赖文件，不包含本机依赖、Git、`.env`、私有数据或验收截图。

[Docker / GHCR 工作流](.github/workflows/docker.yml) 对 feature/release/PR 验收；main 成功后发布 latest，版本标签发布对应不可变版本，预发布不更新 latest。发布使用 `GITHUB_TOKEN`，推送刚验收的同一个镜像。fnOS FPK 检查保留为手动流程，独立发布不需要 fnpack 或 NAS。

验收证据见 [独立验收记录](docs/validation/2026-12-29-standalone.md)，回移植见 [回移植说明](docs/backport.md)。更新时停服务备份完整 `/data`，保持 UID/GID 与挂载路径；schema1 升级前生成私有备份，旧版不能读取新库。单个 `/data` 只允许一个实例。

原创/GUI 沿用 [Apache-2.0](LICENSE)，运行环境构建器沿用原 MIT；Duplicity、rclone、运行库各自许可及源码来源随制品保留，见 [NOTICE](NOTICE) 和 `licenses/`。

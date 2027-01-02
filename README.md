# Duplicity Backup

Duplicity Backup 提供手动和定时备份、独立恢复任务、历史代次、完整链保留，以及加密配置包的导出和导入。任务按顺序选择一个或多个来源，引用一个处理器和一个目标。处理器可以组合成可复用的处理链。

当前版本只接受 SQLite schema 3 与本应用的 DBPK v1 配置包。服务发现不支持的数据库格式时拒绝打开，保留原数据。单个 `/data` 只允许一个实例。镜像架构为 **linux/amd64**，版本见 [docker/version.json](docker/version.json)。另提供可选的 fnOS FPK 构建。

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

## 使用

1. 在“来源”保存授权共享下的目录或单个文件。目录路径可以留空，表示共享根目录。
2. 在“处理器”保存 Duplicity 配方，选择仅全量或全量与增量。需要独立文件时，可按顺序组合 JSON 归档、gzip 压缩和加密。使用 NOP 可将文件树直接复制到新目录。
3. 在“备份目标”选择目标类型。Duplicity 仓库与独立文件支持本地、原生远端或 rclone 位置。新目录目标只写入尚不存在的共享子目录。浏览器下载目标只支持手动取回文件，启用计划前须先换成持久目标。
4. 新建任务依次选择来源、处理器、备份目标并确认。单一目录可以挂载到根目录。共享文件和多个来源都要填写相对挂载路径，例如 `docs/list.txt` 和 `photos`。路径不能相同或相互包含。应用配置和 Duplicity 恢复点必须是唯一来源，挂载路径留空。任务名称可留空。
5. 点击“立即备份”并确认。任务受理后在后台执行，关闭页面不会取消。运行记录显示最终结果。概览页可设置计划、超时、重叠策略和保留规则。
6. 在“恢复点与恢复”选择 Duplicity 任务和当前或历史代次。读取恢复点，选择“恢复到新目录”，确认后创建固定到该点的恢复任务，再点击“立即恢复”。执行时重新核验恢复点和目录权限，不覆盖已有目录。

### 导出与导入配置

**请将配置包、解密口令和取回远端配置包所需的访问方式分别妥善保管。** 配置包包含私有凭据、加密口令、Remote 定义、来源、处理器、目标、任务、调度设置和历史代次。用户文件、备份仓库、运行记录、缓存、锁及运行中的进程均不在包内。恢复用户文件仍需要原备份仓库。

- 在“设置 → 导出配置”输入口令。选择“手动下载”并点击“创建并执行”，在运行记录中下载。只有本次执行用户可以取回，15 分钟后失效。另可预先创建“独立文件”目标，选择该目标并点击“创建并设置计划”，核对并启用定时导出。
- 配置切换、回滚重新打开或服务重启后，旧窗口的操作确认失效。刷新时保留未提交的旧草稿供核对。请放弃旧草稿，重新打开操作并核对新配置。
- 配置包必须含实时 Remote 目录 `rcloneDefinitions`，包括未就绪草稿。独立的 `remoteConfigs` 保存就绪缓存。恢复目录时不会从缓存重新加入已移除的 Remote。
- 导出会创建可见的普通任务，使用应用配置来源和 JSON 归档 → gzip 压缩 → AES-256-GCM 加密处理链。无需先备份用户文件。DBPK v1 限制明文归档和解压结果各为 64 MiB，完整包最多 65 MiB 加 4121 字节。口令为 1 至 4096 字节 UTF-8。
- 新安装中打开“设置 → 导入配置”，上传配置包并输入口令，选择“预览配置”。核对名称、数量和将暂停的计划。上传和预览各有效 5 分钟，请勿同时在多个窗口上传。
- **确认替换前先另存当前配置。** 应用会停止进行中的任务并整体替换配置，原运行记录随之清除。连接断开后可重开页面核对导入状态。如果服务已重启，请直接核对当前配置。导入后所有计划暂停，先核对挂载、共享权限和远端连接，再由执行用户逐个启用。

### 目录与权限

| 容器目录 | 用途 |
| --- | --- |
| `/data` | 私有 SQLite、凭据、rclone、历史、运行状态和暂存，须由运行 UID 持有并可写 |
| `/shares/source` | 来源，只读挂载即可 |
| `/shares/restore` | 恢复目标，须可写 |
| `/shares/repository` | 可选本地备份仓库，须可写 |

`/shares/<名称>` 的实际目录挂载自动出现在界面，不需要 fnOS 或授权 JSON。运行用户使用数字 UID/GID，目录权限由部署者设置；应用不会递归修改用户数据属主。`/data`、来源、恢复和本地仓库必须独立，不允许父子或别名重叠。Compose 不自动创建拼错的宿主路径。

任务先将来源、处理器和目标编译为执行计划。Duplicity 直接读取获授权的原目录；归档、压缩、加密与文件上传通过有背压的流连接，不复制来源，不生成应用层中间产物，也不要求提前知道总大小。任务详情的“查看执行计划”可核对处理顺序、资源及脱敏命令参数。

直接读取不是文件系统一致性快照。读取时持续核验权限及目录身份，拒绝链接、硬链接和特殊文件；不承诺 ACL、所有者及完整元数据保真。Duplicity 仍需要临时分卷和签名缓存，工作盘应足够容纳这些引擎工作文件，但无需容纳整个来源。恢复直接写入目标盘的私有最终对象，核验后同盘发布，不再复制一份完整恢复树。空间检查不是配额。来源被撤回或丢失后仍可读取远端点并恢复到其他可写目录。

当前 Duplicity 执行支持单目录来源且挂载路径留空。多来源逻辑挂载可用于流式归档；需要物理目录视图的 Duplicity 组合会在读取内容前报错，不回退到暂存。远端独立文件上传要求后端具备 `PutStream` 能力，避免 rclone 为未知长度内容使用本地中转文件。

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
- 导入先脱敏预览、选择条目，同名替换必须确认；源文件不改写、不持续同步。fnOS 提供当前用户个人配置导入。Docker 下“个人配置”页说明此项不可用，不扫描宿主 HOME。
- 不支持的后端、外部命令、任意本地文件引用和 OAuth 向导不会被静默当作有效配置使用。SFTP 固定禁用远端 shell/哈希探测。
- 更换原生 S3 凭据时，留空沿用原值。改用长期密钥时勾选“清除已保存的 Session Token”，同一目标、同一地址的历史代次也会清除该临时令牌。其他地址的访问凭据保持原样。
- 普通文件的 JSON/base64 归档采用流式编码，保留既有文件格式，不再受配置包的 64 MiB 总量限制。来源目录遍历最多 128 层；应用配置快照和配置包仍保留原有大小上限及认证校验。
- Duplicity 处理器默认压缩开启、卷大小 200 MiB、全量周期 1W、加密关闭。可启用 GPG 口令加密和 D/W/M/Y 周期；立即备份可强制全量。
- 私有目录为 0700，数据库与配置文件为 0600。私有定义及历史快照保存实际凭据，可能含明文口令。SQLite 本身不加密，rclone obscure 也可还原。公开接口不回显秘密，口令不写入浏览器存储或命令行参数。请保护并备份整个 `/data`，另存加密口令。

旧暂存执行版本的 Duplicity 任务升级时会自动建立一次 `executionVersion: 2` 新代次，首次备份为全量。旧代次、仓库文件和恢复入口继续保留，不将原目录备份混入记录暂存路径的旧链。新代次扩展随配置包保存，包含该扩展的配置与数据库应使用本版或更新版本读取；原有配置包仍可导入。

来源绑定、目标位置或处理器内容变化会创建新代次，包括被引用的处理链节点。已受理任务使用当次冻结的深快照。旧位置和口令供历史恢复。只改名称、计划、执行设置或保留策略不创建代次。只轮换同一连接的密码保持仓库身份。恢复任务固定引用原代次，改当前目标不会使其漂移。

### OpenWrt 静态配置（SSH）

来源和恢复目标各有两种类型：**OpenWrt DHCP静态绑定（SSH）**、**OpenWrt DNS静态解析（SSH）**。前者保存原生 UCI `host` 记录，包含主机名、多 MAC、地址、租期和标签引用；后者保存原生 UCI `domain` 主机名记录，支持 IPv4/IPv6。hosts 文件、额外 dnsmasq 文件、CNAME、代理插件和动态租约不在范围内。

SSH 必填主机、认证凭据（密码或私钥二选一）及已核对的 known_hosts 主机密钥；端口默认 22，用户名固定 root。私钥加密时另填口令。编辑可保留已保存凭据；连接测试仅核验身份、能力和读取配置。无需在 OpenWrt 安装额外编码工具。

每个任务选择一个 OpenWrt 类别来源，可复用现有 Duplicity、文件归档、压缩和加密处理器，备份支持定时。使用 Duplicity 仓库时，从恢复点选择同类别 SSH 目标创建独立恢复任务。也可将 JSON 恢复到新目录查看。

SSH 恢复仅允许手动执行，执行前先预检并确认备份/目标条数，**替换该类别全部记录**；零条备份会明确提示清空。其他配置及服务启停状态保持，原本停止的服务不会被启动。标签策略或 DNS 实例不兼容、未提交修改、目标变化、确认过期及类别不匹配均拒绝写入。备份不携带 SSH 登录凭据；应用自身的完整配置包仍包含私有连接配置。

恢复通过远端锁、候选校验、原子替换、重载及读回检查完成。重载验证失败时按条件回退；断线或结果不确定不会自动重试，请先核对运行记录和设备。LuCI 等外部管理工具不共享本应用锁，恢复期间应避免同时编辑同一配置。

### 调度与后台执行

支持每日、每周、每月指定日/月底及五段/六段 Cron，使用 IANA 时区并预览未来执行。事件按浏览器本地时区显示；保存和恢复点标识使用 UTC。

定时并发默认 2，可设 1–8；同任务支持 skip/replace。同仓库操作互斥，不同代次可以并行。停止、replace 和超时等待子进程退出后才释放执行槽。默认超时 21600 秒，可在执行设置修改。

当前 Remote 缺失或配置不完整时，手动执行会被拒绝。定时执行在运行记录显示失败和触发时间。请修复当前 Remote，任务不会自动使用历史凭据，也不会立即重试。

重启不补跑、不重试，中断记录保留。恢复任务再次执行时若目录已存在将失败。关闭计划不停止正在运行的执行。请求受理不代表成功，以运行记录的最终状态为准。

### API 的配置实例校验

在应用的 `api/` 路径下调用 `GET status`，取得响应中的 `configurationInstance` 和响应头 `X-DB-CSRF`。每个写请求（含 POST 预览、下载和导入）都要提供唯一的 `X-DB-Instance: <configurationInstance>`，并继续满足管理员、同源、CSRF 和实体版本校验。普通 GET 也可以携带此条件。读取同一界面所需的数据时使用相同值，发生 `409 configuration_instance_changed` 时丢弃本批响应，重新读取状态和全部数据。重新读取不能为旧草稿或旧确认换发实例标识。已受理的导入仅能用原用户、原实例和同一 token 重取对应操作结果。详见[接口契约](docs/superpowers/specs/2026-12-31-source-processor-target-model-design.md)。

### 保留和清理

任务默认保留全部。独立文件可按文件数量或年龄清理。自动清理前会在已校验的版本列表中核对本次写入的文件标识。如果该文件缺失或将被删除，跳过整次清理并显示警告，保留已确认的写入成功结果。Duplicity 仓库可选“保留最近 N 条完整链”或“按年龄清理旧链”，规则互斥。一条完整链＝一次全量及其后增量。

保留设置不立即删除。成功备份确认新恢复点并持久记录检查点后，使用 Duplicity 原生规则清理当前代次。清理失败或结果不确定时，仍保留备份成功，显示警告，不自动重试。

“预览清理”只读，不保存、不删除；预览按完整链列出受影响点，支持翻页。确认时核对版本和远端集合，变化后必须重新预览。可以明确确认立即清理预览中的旧链；不能任意删除单个增量或活动链。年龄规则保留较新点仍依赖的链。

删除任务会一并删除该任务的代次和运行记录，保留用户文件、仓库、可复用定义及其凭据。仍被任务或处理链引用的定义不能删除。历史代次保留独立快照和必要凭据。即使已删除恢复任务，单独保留的恢复点来源也可能阻止删除原备份任务。

## 开发、测试与发布

```sh
npm ci
npm test
python3 -m unittest discover -s tests -v
npm run build
npm ci --prefix scripts/browser-tools
scripts/browser-tools/node_modules/.bin/playwright install chromium
node scripts/check-source-processor-ui.mjs
node scripts/check-lan-discovery-ui.mjs --check
for check in standalone-ui browser ui-parity remote-form-ui rclone-imports remote-directory-picker rclone-connection-ui; do
  node "scripts/check-$check.mjs"
  node "scripts/check-$check.mjs" --https
done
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

[首轮本地验证记录](docs/validation/2027-01-01-source-processor-target.md) 和 [最终 Linux / FPK 验收](docs/validation/2027-01-01-config-takeover-linux.md) 分别记录源码及制品结果。`docker/check.sh` 包含真实 Duplicity 全量、增量与恢复，S3 多文件全量、独立加密配置包的远端发布与保留、SMB 目录备份、容器重建和独立配置接管；配置接管覆盖不同口令的两代仓库，导入无缓存新安装后继续增量并恢复五个点。单独执行配置接管可在完成上述构建后运行：

```sh
docker run --rm --init -e DB_CLI=/opt/duplicity/app/bin/duplicity-backup-worker duplicity-backup:test node scripts/check-real-config.mjs
```

原创/GUI 沿用 [Apache-2.0](LICENSE)，运行环境构建器沿用原 MIT；Duplicity、rclone、运行库各自许可及源码来源随制品保留，见 [NOTICE](NOTICE) 和 `licenses/`。

直接执行的实现边界和验证结果见 [直接读取与流式执行验收](docs/validation/2027-01-02-direct-execution.md)。Docker 检查包含 32 MiB 只读来源在 16 MiB 应用工作盘中的备份/恢复、旧暂存代次迁移，以及真实未知长度远端文件上传与保留。

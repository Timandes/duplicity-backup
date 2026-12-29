# Duplicity Backup

飞牛 fnOS 的独立目录备份应用。内置 duplicity 3.2.2 及其 Python/GnuPG 私有运行环境，界面与飞牛接入复用 [fnos-proxmox-backup](https://github.com/Timandes/fnos-proxmox-backup)，运行环境构建复用 [fnos-duplicity](https://github.com/Timandes/fnos-duplicity)。**rclone 使用 fnOS 内置程序，FPK 不包含 rclone，也不依赖独立的 rclone/duplicity FPK。**

应用版本 0.1.12，包名 `duplicity-backup`，x86-64，要求 fnOS 1.2.0401+ 与 `nodejs_v22`（Node 22.13+）。本项目是第三方应用。

## 使用

通过飞牛桌面以管理员身份打开应用，并在应用设置中授权来源、备份目标和恢复目标共享目录。每次文件操作重新检查当前管理员 ACL；没有授权时不会执行文件操作。

1. 在“备份目标”创建本地目录、Duplicity 原生远端或 rclone 远端目标。
2. 在“备份任务”选择来源共享及相对路径，选择目标，设置 GPG 口令加密、压缩、卷大小和全量周期。
3. 点击“立即备份”：首次全量，随后增量，超过全量周期时新建全量链。也可以选择本次强制全量。
4. 在“恢复点与恢复”选择任务和仓库代次，读取远端恢复点，再恢复到授权共享中的新目录。已有目录不会被覆盖。

任务名称留空使用“备份”＋共享目录名；目标名称留空使用目标位置。名称可在编辑时清空以恢复默认值。

默认卷大小 200 MiB、全量周期 1W、压缩开启、加密关闭。应用不会自动删除旧链；首版不提供定时、保留清理或覆盖恢复。

UI 保留参考项目的左导航、中央列表、右侧向导、窄屏抽屉与未保存提示。来源先按授权暂存，不是文件系统一致性快照；GUI 拒绝链接、硬链接及特殊文件，不承诺所有权/ACL/完整元数据保真。暂存文件沿用参考实现的复制时间，未改文件也可能被增量扫描，暂未优化这一性能开销。暂存和恢复需要实际可用空间；空间检查不是磁盘配额，也不对备份大小或文件数另设固定上限。

## 备份目标

本地目录必须位于获授权的可写共享内，并与来源相互独立。每个任务/代次使用 `tasks/<taskUUID>/generations/<generationUUID>`，不同任务不混写同一备份链。

原生远端支持 `s3://bucket/path`、`sftp://host/path`、`webdavs://host/path`；凭据在独立字段填写，不放入 URL。SFTP 需要独立核对的 known_hosts 主机密钥行。连接保持 TLS/SSH 身份验证，不提供跳过验证选项。

rclone 使用应用专用的持久配置 `${TRIM_PKGVAR}/workflow/rclone.conf`。在“备份目标”下方的“rclone 配置”中，新建、编辑或删除 Remote；rclone 目标仅选择 Remote 与远端路径，不再逐目标粘贴配置。

导入默认根据当前飞牛登录 UID 的系统 HOME 自动检查 `.config/rclone/rclone.conf` 和旧版 `.rclone.conf`。检查只返回路径/状态；点击预览才读取，原文不会返回浏览器。确认导入重新检查用户读取权限和文件摘要；来源变化或五分钟预览过期需重新预览。自定义 `XDG_CONFIG_HOME`、`RCLONE_CONFIG` 和 `--config` 不能从服务环境推断，可通过“其他导入方式”选择已授权 NAS 目录并填写相对文件路径，或上传/粘贴 UTF-8 明文配置。

预览后勾选要导入的 Remote；同名替换需要明确确认，未选条目与其他已有 Remote 保留。不支持的后端/字段标为不可导入，加密文件需先在自己的环境中导出明文。导入是一次复制，不改写用户原文件或权限、不继续同步，也没有直接引用入口。导入后的 Remote 供应用管理员共享使用。

支持 S3、SFTP、WebDAV、SMB 网络后端及明确字段白名单，不接受 local/alias/union、外部命令、凭据辅助程序或任意本地文件引用。SFTP 的源 `known_hosts_file` 路径不会读取：导入后通过编辑 Remote 补充可信 known_hosts 主机密钥行，应用保存私有主机密钥文件，再写入标准 `known_hosts_file`。未补充时不能用于新目标。SFTP 配置固定禁用远端 shell/校验命令探测；导入的探测命令缓存替换为禁用值，保留 SSH 主机身份验证和 duplicity 自身的数据校验。

秘密字段不回显；编辑时可保留、替换或明确清除。WebDAV/SMB/SFTP 密码在 UI 中填写原文，后端通过系统 `rclone obscure -` 的 stdin 转换；导入的 `pass` 按已有 obscure 格式保留。obscure 可以还原，不能视为静态加密。需要 OAuth 的云端向导仍未提供。

配置文件由应用账号持有，目录 0700、文件 0600，严格拒绝符号链接/硬链接与宽松权限。保存采用临时文件、fsync、原子替换，并检查 revision；应用内备份/恢复期间禁止编辑。Remote 被当前目标引用时不能删除。所有管理员共享应用配置，不是按登录用户隔离。

旧版目标升级时自动迁入稳定的独立 Remote 别名，避免同名不同服务器冲突，保留任务和原仓库代次。位置变化建立新代次，密码轮换保留仓库身份。当前配置直接使用持久文件执行；SQLite 历史快照及应用私有历史配置文件保留旧位置的恢复能力。卸载仍需确认清除应用自身数据。

服务只检测系统 `/usr/bin/rclone`、`/usr/sbin/rclone`，不下载替代程序。应用状态分别显示 duplicity 与 rclone 可用性。rclone 缺失只影响 rclone 目标。NAS-11 / fnOS 1.2.0800 已确认使用 `/usr/bin/rclone`，其他固件仍需检查。

## 配置、历史与生命周期

任务 UUID 不变，来源/目标位置/加密或压缩选项变化时创建新代次，旧代次保留原位置与加密口令供恢复。只改名称或轮换连接密码保留仓库身份；rclone 更换 endpoint/后端等位置配置会创建新代次。目标被当前任务或旧代次引用时不能删除。

原生远端凭据、加密口令和 rclone 历史快照保存在应用账户私有 SQLite，当前 rclone 配置保存在专用持久文件，目录 0700、数据库及配置 0600；API 不回显秘密，不存入浏览器持久存储，不写入命令参数和日志。这不属于静态加密，多个管理员共享应用配置。删除任务会删除该任务的应用内代次、口令和历史，备份文件保留；请自行保存加密口令。

Web 服务、备份及数据清理以非 root 应用账户运行，通过飞牛网关校验管理员与同源/CSRF；HTTP、HTTPS 均可使用。0.1.6 起生命周期声明 root 模式，核对构建锁定摘要、原子发布受保护的启动文件、恢复应用私有目录归属并准备窄辅助程序和网关 Socket 链接后降权。启动检查同时验证应用账户的实际写权限，兼容 fnOS TrimACL 的目录穿行行为。辅助程序只允许应用账户调用，接受可信网关 UID 和两个固定配置位置标识，不接受任意路径/命令；在打开任何用户文件前永久切换为该用户，拒绝链接/特殊文件/非本人所有的配置及超过64KiB的文件。原配置权限不变。当前 fnOS 个人文件授权只支持存储卷路径，不能覆盖系统 HOME，因此使用此受限组件。

网关入口的 `duplicity-backup.sock` 是 root 持有的链接，实际 Socket 位于应用私有 `service/gateway.sock`、0600。每次 GUI 命令由子进程监督器跟踪全部后代（包含独立会话的 GPG agent），停止或服务异常退出时清理这些进程，升级保留配置；卸载向导明确确认后才清除应用私有数据。源文件、备份和已恢复目录保留。

## 命令行

安装后提供独立全局入口，不抢占独立 Duplicity 应用的 `duplicity` 链接：

```sh
duplicity-backup-cli --version
duplicity-backup-cli full --no-encryption /path/to/source file:///path/to/backup
/var/apps/duplicity-backup/target/bin/duplicity --help
```

CLI 以调用者身份运行，使用调用者的 HOME/GPG/rclone 配置；GUI 使用应用私有配置。命令行符号链接支持等能力与上游一致。

## 开发与构建

```sh
npm ci
npm run build
npm test
python3 -m unittest discover -s tests -v
npm start
```

`npm start` 的 `http://127.0.0.1:4173` 只提供只读预览。正式文件操作及原生辅助程序需要 Linux。Node SQLite 在 Node 22 中仍为实验性 API。

浏览器配置测试使用完全独立的合成执行器，不访问真实云端：

```sh
npm ci --prefix scripts/browser-tools
scripts/browser-tools/node_modules/.bin/playwright install chromium
node scripts/check-browser.mjs
```

在 Linux x86-64 上安装 C 编译器和 Python 3，准备锁定运行环境：

```sh
python3 -m scripts.build_runtime fetch --inputs inputs
python3 -m scripts.build_runtime stage --inputs inputs --destination dist/runtime-stage
DB_CLI="$PWD/dist/runtime-stage/app/bin/duplicity-backup-worker" node scripts/check-real-engine.mjs
sh scripts/smoke-runtime.sh "$PWD/dist/runtime-stage/app/bin/duplicity"
```

构建 FPK（先运行 `npm run build` 和 `npm test` 生成 Linux 辅助程序）：

```sh
python3 scripts/build-fpk.py \
  --runtime-stage dist/runtime-stage --stage dist/fpk-stage \
  --fnpack /absolute/path/to/official/fnpack --nosign
```

macOS 可构建界面、组装私有运行环境与 FPK，但三个 C 辅助程序必须来自 Linux x86-64，使用 `--native-bin /path/to/linux-helpers` 显式传入。构建器拒绝 Mach-O/ARM 辅助程序、版本不一致及覆盖既有 stage。官方 fnpack 1.3.4 的 URL/摘要在 `upstream/fnpack.lock.json`，使用前须校验。

`--nosign` 产物仅用于本地调试；正式签名用 `--key /private/path/key --cert /private/path/cert` 替换 `--nosign`。构建器完整回读内容、权限、链接、元数据与 manifest checksum，再输出 FPK 和 SHA-256。签名记录检查不替代密码学验签。不会从其他仓库导出机密，也不会自动发布或安装到 NAS。

CI 在两种 Node 22 版本运行后端/界面/打包检查，包含真实运行环境及实际 FPK 解包后的备份恢复。未签名 FPK 不作为公开附件上传。NAS-11 安装、本地和隔离 SFTP 文件闭环已通过；真实外部 S3/WebDAV/SMB 服务仍需独立验收。

## 来源与验证

运行环境从官方 Debian 包与 PyPI wheel 的固定版本、URL、大小、SHA-256 离线组装，不执行 APT/pip 或包维护脚本；输入清单不是 Debian OpenPGP 验签。源码来源及许可证随包保留。程序原创/GUI 派生部分采用 Apache-2.0，运行环境构建器采用原 MIT，duplicity 及第三方库采用各自许可证，见 `NOTICE` 与随包材料。

本地验证见 [首版验证记录](docs/validation/2026-12-12-local.md)；GitHub CI、实机 0.1.1 产物和文件闭环见 [NAS-11 验收记录](docs/validation/2026-12-13-nas11.md)。

UI 参考主干 `f7aa6fe`，基准见 `upstream/ui-reference.lock.json`；任务和目标表格支持整行选择，详细差异与回归范围见 [UI 对照记录](docs/validation/2026-12-13-ui-reference-audit.md)。

0.1.3 的逐字段必填规则、留空默认值、编辑按钮及校验对照见 [表单元素复核](docs/validation/2026-12-13-ui-field-audit.md)。

0.1.5 的应用持久 rclone 配置、导入/编辑、迁移及历史恢复验证见 [持久配置验收](docs/validation/2026-12-13-persistent-rclone.md)。

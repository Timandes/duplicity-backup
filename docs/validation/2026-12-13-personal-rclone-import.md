# 0.1.10 个人 rclone 配置定位与受控导入

用户明确要求先核实飞牛机制，再补齐自动定位、受控复制导入，提交推送并升级 NAS-11。实现分支 `feature/personal-rclone-import`，初始功能提交 `b73268265815e8ec2b4395480e422e1f0a4b5b92`，最终实机兼容修复 `58353480f149639d8f30bc21d706ccf3c58fc0ea`。

## 已核实机制

- 官方 [个人文件授权](https://developer.fnnas.com/api/authorization/user-access/) 支持 SDK `pickUserFile/authorizeUserFile`，系统为应用账户赋予路径 ACL；它没有把 Web 服务变成当前登录用户。官方 [权限检查](https://developer.fnnas.com/api/authorization/file-acl/) 只检查指定 UID 的权限，不代读文件内容。
- NAS-11 当前为 fnOS 1.2.0800。只读检查固件公开静态资源 `index-B0cXg_s1.js`，个人授权的 e8/t8 路径校验限定首段为 `/vol(?:0[012]|[1-9]\\d*)/`，不接受 `/home/...`。这条限制是当前固件证据，不假称所有将来版本都相同。
- 账户系统给 UID1000 的 HOME 为 `/home/timandes`；现有应用 UID985。没有读取真实个人配置内容，也未改个人配置 ACL。

## 实现边界

- 默认通过可信网关 UID 查询系统账户 HOME，只检查 `.config/rclone/rclone.conf` 与 `.rclone.conf`。检查不读取文件正文，点击预览才读取。不能推断用户 shell 的自定义 XDG/RCLONE_CONFIG/--config。
- 生命周期按官方 [Root 模式](https://developer.fnnas.com/docs/core-concepts/privilege/) 准备 root 持有的辅助程序及网关 Socket 链接，再使用 runuser 降为应用账户运行 Web/备份/数据清理。root 持有的代码目录与特权入口拒绝应用账户实际写入。实际 Socket 在应用私有 service/gateway.sock，0600，入口链接由 root 持有。
- 窄原生辅助程序仅允许应用账户调用，只接受 UID、inspect/read 与 standard/legacy；不接受任意路径/命令。在打开用户文件前 initgroups + setresgid/setresuid 永久降为该用户，清除环境、禁止提权和 core dump；逐级 no-follow，拒绝符号链接/硬链接/特殊文件、非本人所有、超64KiB及读取中变化的文件。它本身不修改源文件/权限。
- 自定义 NAS 配置仅从当前用户可读、已授权给应用的共享目录读取相对路径，目录 FD 固定与 no-follow，读取前后检查当前用户 ACL。配置正文不返回浏览器；预览返回脱敏 Remote 与 UID绑定、五分钟有效的 token。token 仅保留来源和摘要；确认时重新读取并比较摘要，源变化/权限撤回/进程重启均拒绝旧预览。
- 导入仍复制到应用持久配置，与源文件独立；导入后的 Remote 供应用管理员共享使用。加密配置、不支持后端/字段和 SFTP 外部引用沿用原规则。

## 验证

- 后端来源模块从不存在的 RED 到 UID/token/TTL/源变更/NAS授权 GREEN；工作流验证源正文不进响应、跨用户 token 拒绝、变更源不保存、成功后 token 失效。
- 隔离 Linux 的 root-only `scripts/check-personal-helper.py` 只创建自己的测试账户和临时 HOME，验证0600读取、UID隔离、固定位置及链接/FIFO/所有者/大小拒绝；再运行实际 cmd/main 和非root网关，通过真实helper完成发现/脱敏预览/复制导入、重启保留及确认卸载，保留源内容和0600权限。
- 最终 0.1.10 隔离 Linux：实际 root 生命周期、0600 个人文件读取与受控导入、启动文件摘要防篡改、旧写入句柄隔离、升级目录归属恢复、私有 Socket、非 root 服务和卸载均通过；完整后端132项，129通过、3环境跳过、0失败。Python19项通过。
- 最终提交的 CI：[49437787010](https://github.com/Timandes/fnos-duplicity-backup/actions/runs/49437787010)，涵盖 Node22.13.0/22、源码及实际FPK的 HTTP/HTTPS UI、真实备份恢复和个人读取组件隔离验收。两项 job 全部成功；含个人自动定位/预览、NAS配置、上传/粘贴及移动端回归。
- 本机实际包 `dist/personal-rclone-fpk-010/duplicity-backup.fpk`，SHA256 `fa111d5df942b7d1250e4923e26619af547370638e842852597b1c8461b6ff8f`；8345个文件/链接逐一核对 NAS 安装载荷，无差异。安装后的 cmd/main 也与包内完全一致，SHA256 `5df5789e0205e51ae63c174fff2ac988e36de6c3290fcfce1134e8af0368831b`。此为未签名的本地调试包，未发布正式 Release。

## NAS-11 实机验收（2026-12-15）

用户明确授权 nas-11 升级及本次 root 生命周期权限后，经正常应用中心手动升级至0.1.10，应用中心显示“打开”，桌面应用可正常操作。

- 安装时 fnOS 把代码解压为 root:root 0775，并可能把原有应用私有数据改为 root 持有。启动准备只规范已登记的四个私有目录内、同文件系统、root或应用UID持有的目录/普通单链接文件/Socket；固定 inode，不跟随符号链接或硬链接，不更改共享目录或源备份文件。
- root 执行的准备 JS、降权包装器和 setuid 组件先复制为新0600 inode，确认快照目录及文件对应用账户不可写，检查包构建时写入入口的三个 SHA256，再以新 inode 原子替换。新的 JS/包装器 root:root0755，读取组件 root:应用组4750。这样旧的可写文件描述符不能修改新入口。
- 实机探针证实 TrimACL 下 root新建0700目录仍可被应用穿行，普通setfacl清理及原生exclude继承不改变这一行为；但应用不能创建目录条目，也不能读写root0600文件（实际 open 返回 EACCES）。因此使用“不可写”检查，而非把“不可穿行”作为安全前提。探针全部清理。
- 旧版保护检查同时阻断正常停止，升级过渡仅在该应用目录内按已知旧/新摘要核对后发布已审查入口；此后0.1.10正常应用中心安装，最终入口/载荷与FPK一致。未更改系统安全配置。
- 四个应用私有目录985:979、0700；网关PID549809以UID985运行；实际Socket为UID985/0600，target入口为root持有的链接。三个受保护文件均通过实际应用写权限检查。
- UI按当前网关UID1000自动显示 `/home/timandes/.config/rclone/rclone.conf` 与 `/home/timandes/.rclone.conf`。这两个真实默认配置均不存在；只创建独占的合成旧版配置，自动发现“已找到个人配置”，预览正确显示 `acceptance_016 · s3 / 可导入`，不显示合成secret；未把合成Remote保存到应用。
- 合成文件以O_EXCL创建，清理前校验所有者、inode/dev、单链接和摘要，仅删除未变化的本次fixture与标记。清理后UI重新显示两个默认配置均未找到；未读取或修改已有真实个人配置。0任务、0目标、0Remote保持。
- “其他导入方式”正确列出已授权 tmp2、相对配置路径、NAS预览，以及浏览器上传/粘贴。自定义路径不猜测用户shell环境中的 rclone config file 结果。
- 应用状态显示内置 duplicity3.2.2、系统rclone v3.67.5-DEV；tmp2共享仍可读/可写。
- 在UID1000独立临时数据中，使用实际安装的服务模块和worker、NAS系统rclone完成真实SFTP全量/增量、GPG加密、SSH主机固定、密码轮换、后端切换后的旧历史恢复、重建工作流后恢复与原配置不变验证。测试脚本和临时数据均已清理，无生产任务触发。

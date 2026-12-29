# Personal rclone import

用户已选定：核实 fnOS 用户文件读取机制，自动定位当前用户配置，受控复制导入，提交推送并更新 NAS-11。

调查：官方个人授权通过 SDK authorizeUserFile/pickUserFile 赋予应用 ACL；当前1.2.0800固件 e8/t8 校验只接受 vol0[012]/vol[1-9] 路径，不能覆盖系统 HOME。checkUserACL 只检查权限，不替用户读取文件。没有把应用身份变成当前登录用户的文件读取接口。

实现：生命周期 root 模式只用于准备 root 持有的窄辅助程序与网关 socket 链接，Web/备份/卸载数据清理由应用账户运行。helper 仅允许应用账户调用，按可信网关 UID 查 passwd HOME，先永久降为目标用户再打开标准 .config/rclone/rclone.conf 或旧 .rclone.conf；禁止任意路径、命令、符号链接/硬链接/特殊文件、非所有者和超64KiB。自动检查只读元数据，用户点击预览才读取配置。未授予其他用户配置的通用访问入口。

NAS 自定义文件：只从已授权共享目录读相对路径，固定目录 FD/no-follow、每次当前用户ACL检查。预览只返回脱敏 Remote + UID绑定5分钟token；token仅保存来源和摘要，确认时重新读取并比较，源变化/权限撤回/重启均拒绝；不把原文送到浏览器。导入仍复制到应用持久文件，不修改原文件/权限。

- [x] 后端 source 会话、UID/摘要/TTL/权限回归。
- [x] 原生 helper 隔离 Linux 多 UID/0600/链接/大小/命令限制验收。
- [x] root生命周期准备与非root服务/卸载/升级回归。
- [x] UI 默认个人定位、预览、NAS共享文件导入、上传/粘贴回归。
- [x] 全测试、源码/实际FPK双协议CI、提交推送。
- [x] 用户于2026-12-15明确授权升级；正常应用中心更新NAS-11至0.1.10，8345载荷与启动入口核对无差异，非root网关、个人自动定位/合成脱敏预览、系统rclone真实备份恢复通过。TrimACL及升级归属问题已修复并记录在验收文档。

参考：https://developer.fnnas.com/api/authorization/user-access/、https://developer.fnnas.com/api/authorization/file-acl/、https://developer.fnnas.com/docs/core-concepts/privilege/；本机临时保存官方 Markdown、SDK0.7.0声明与固件代码片段用于核实。

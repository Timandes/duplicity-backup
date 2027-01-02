# OpenWrt 分类配置 SSH 验收

日期：2027-01-02。分支：`feature/openwrt-static-config-ssh`；基线：`c823560`。

## 功能与边界

来源和目标分别新增 `OpenWrt DHCP静态绑定（SSH）`（原生 UCI host）和 `OpenWrt DNS静态解析（SSH）`（原生 UCI domain）。SSH 固定 root，校验已核对的 known_hosts，支持密码、私钥及加密私钥口令。公开定义、历史代和运行结果均不包含登录凭据。

恢复使用固定恢复点，先预检、显示来源及目标条数，再消费一次性确认。执行时重新检查备份内容、目标文件及身份。只替换选定类别的全部记录，零条代表明确清空；其他类别、原始配置片段和服务角色保持。标签、实例、同名节冲突及不支持字段在写入前拒绝。

## 隔离环境

- macOS ARM64，Node.js 22.23.3：单元/集成测试、双 Vite 构建、真实浏览器验收。
- 新建 Debian 12 x86-64 全系统 QEMU 虚拟机，Node.js 22.24.0、GCC 12.2；应用测试使用普通用户 uid 1000。
- 使用项目哈希锁定的 x86-64 Python 3.11、Paramiko 和 Duplicity 3.2.2 运行文件，以及从当前 C 源码编译的原生助手。
- 独立 OpenWrt 23.05.5 x86-64 全系统 QEMU 虚拟机，原生 UCI、Dropbear 和 dnsmasq。使用本次生成的测试密钥及合成记录，配置带专用 fixture 标记。
- 固件来自 [OpenWrt 23.05.5 x86/64](https://downloads.openwrt.org/releases/23.05.5/targets/x86/64/)，ext4 combined 下载文件 SHA256：`f5c77659a33bd43cba105cf2f75e56d054fa9e0b9a73dc9f2a5bcb0e126ff7d5`。

所有远端写入仅针对上述新建虚拟机。用户现有路由器、NAS 和已有容器未作为写入测试对象。

## 已通过的检查

| 检查 | 结果 |
| --- | --- |
| macOS `npm test` | 483 项，417 通过、66 项平台/运行环境跳过、0 失败 |
| Linux x86-64 `npm test`（正式暂存运行文件） | 489 项，484 通过、5 项环境跳过、0 失败 |
| Python `unittest discover` | 35 项全部通过（macOS 与 Linux） |
| `npm run build` | 普通 UI 与 fnOS UI 均通过 |
| `check-openwrt-ui.mjs` | 两类来源/目标、必填校验、保留凭据、只读连接测试、备份任务、同类别恢复目标及零条清空确认通过 |
| 既有 `check-source-processor-ui.mjs` | 来源、处理器、目标界面回归通过 |
| FPK 暂存与 `check-payload.mjs` | 运行模块可导入、原生助手可执行、UI 存在、不含测试 fixture |
| `git diff --check` | 通过 |

## 真实 SSH 与 Duplicity 往返

在 Linux 普通用户下运行：

```sh
DB_MODULE_ROOT=/tmp/openwrt-fpk-accepted/app/server \
DB_CLI=/tmp/openwrt-fpk-accepted/app/bin/duplicity-backup-worker \
DB_OPENWRT_ACCEPTANCE=isolated-fixture \
DB_OPENWRT_FIXTURE=/workspace/fixture/connection.json \
node scripts/check-openwrt-linux.mjs
```

fixture 文件为私有测试连接数据；脚本要求显式选择隔离 fixture，并校验远端标记。不得改成用户生产路由器。

已验证密码、私钥、加密私钥认证，错误密码拒绝，主机密钥不匹配拒绝。DHCP 和 DNS 各通过实际工作流创建备份任务、执行 Duplicity、列出恢复点、修改远端记录、创建恢复任务、只读预检、确认后恢复。对比原始及恢复后记录，同时断言其他类别和服务运行/启用状态保持。

审查修复后完整往返的恢复点与结果：

| 类别 | 恢复点 | 恢复条数 | 服务运行 |
| --- | --- | --- | --- |
| DHCP 静态绑定 | `20270102T073846Z` | 1 | 是 |
| DNS 静态解析 | `20270102T074018Z` | 1 | 是 |

额外真实设备检查通过：预检不改变目标文件；预检后外部改动拒绝写入；远端锁拒绝并行操作；停止 dnsmasq 后清空 DNS 保持服务停止；注入一次真实 reload 失败后恢复原文件，并返回回滚结果。

审查后再次通过真实 SSH 验证：最终连接指纹与预检不一致时，在执行远端写入脚本前拒绝。最终交付暂存目录另经 payload 检查及真实只读快照，返回 OpenWrt `23.05.5`、DHCP 1 条和 DNS 0 条；DNS 为零来自明确的清空测试。

实际精简 OpenWrt 暴露的兼容问题已修复并增加回归：不依赖可选 base64/stat 命令；Python `-P` 安全模块路径下正确加载 SSH worker；等待异步 reload 后的服务就绪；同一域名的 IPv4/IPv6 双栈记录均可保存。

## 独立审查与修复

由独立的新上下文审查者只读检查完整分支；无搁置判断。所有 Critical/Important 问题均有先失败后通过的复现测试：

- 实例接口、禁用状态以及标签关联的实例语义须匹配；缺失标签和 networkid 引用拒绝迁移。
- 最终 apply 连接须匹配预检的确切 SSH 指纹，即使另一个密钥也在 known_hosts 中受信。
- 回退副本在发布前准备并校验。回滚前再次检查文件类型、摘要及 UCI 待提交变更；发现外部编辑保留锁与材料，返回待核对。成功分支在最后原生解析后也复核摘要。
- 核对本地候选摘要与远端内容、候选/实际 UCI 导出结果，以及每个运行实例的生成配置。兼容匿名 dnsmasq 的原生节标识。
- 确认页明确显示类别和固定恢复点，说明 hosts、ethers 与插件边界；来源切换清除隐藏挂载路径，多来源时不允许加入 OpenWrt。

保留的 Minor 整理项：重复恢复会累积一个无语义的空行；上方关于“同名节冲突拒绝”的旧验收描述待统一，实际行为依批准设计为安全重命名所恢复的冲突节。两项不影响分类恢复及其他配置的保留。

## 验证限制

这是隔离的真实 OpenWrt 系统及实际打包运行文件验收，尚未在物理路由器或 fnOS NAS 上安装发布。FPK 验证覆盖正式暂存器与 payload，未声称本次完成签名、NAS 安装或生产部署。完整恢复其他固件版本、插件配置、软件包、密钥证书及自定义脚本均不在此次收缩范围内。

在 ARM Docker 用户态模拟中执行 x86 Python 曾出现 QEMU RCU 错误，因此最终端到端验收改为全系统 x86-64 QEMU；没有将该模拟错误当作应用成功或失败证据。

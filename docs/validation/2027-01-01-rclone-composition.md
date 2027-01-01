# 组合 Remote 与依赖图验收

范围：crypt、alias、union、combine；Target 继续选择一个 Remote 和逻辑路径。数据库版本仍为 2，表、外键和 E&R 不变；引用只保存在 rclone 原生字段，依赖图按配置推导。

实现分支：`feature/rclone-composition`，基线 main `3db51fb`。设计和任务见 [设计](../superpowers/specs/2027-01-01-rclone-composition-design.md)、[计划](../superpowers/plans/2027-01-01-rclone-composition.md)。生产 NAS、真实业务配置和远端备份未被访问或修改。

## 结果与证据

| 验证 | 结果 |
| --- | --- |
| macOS Node 22.23.3，`npm test` | 285 项：231 通过、54 条件跳过、0 失败 |
| Linux Node 22.24.0，`node --test --test-concurrency=1` | 291 项：287 通过、4 条件跳过、0 失败 |
| `npm run build` | Web、fnOS 两种构建通过；未增加运行依赖 |
| `python3 -m unittest discover -s tests -v` | 20/20 通过 |
| 源码 HTTP/HTTPS 浏览器 | 新建原四类连接表单、导入五 Tab、四组合模板、依赖勾选、crypt 编辑、依赖图、草稿、窄屏、焦点通过 |
| 原目录选择器与 LAN 来源 | HTTP 目录选择器通过；回环 SMB 真实协商、发现结果回填原表单、冲突后保留并重试通过 |
| 真实 rclone + Duplicity | 四组合 full → points → restore，文件 SHA-256 一致；多层共享闭包、底层位置和 crypt 密码/盐变化后的旧代次恢复、重启通过 |
| 真实目录浏览 | 四组合逻辑路径、combine 映射子目录、包装 S3 缺失前缀、取消/快照清理通过 |
| 真实协议 | S3、HTTPS WebDAV、SMB；S3 alias、WebDAV crypt、combine 的备份/恢复和浏览通过；不可信 TLS 被拒绝 |
| 实际 FPK | 官方锁定 fnpack 生成、回读内容/校验和通过；解包服务可加载新增模块、形成完整私有闭包 |
| 实际 FPK 的真实执行 | 四组合备份/恢复、旧位置/旧 crypt 密码与盐恢复、重启通过；真实目录浏览包括 SMB 通过 |
| 实际 FPK 的 HTTP/HTTPS 浏览器 | 原表单、导入、组合编辑、依赖图、动态刷新与删除保护通过；界面使用合成执行器，真实 CLI 结果在上一行独立验证 |

Linux 条件跳过涉及非 Linux 分支及容器未授权的挂载能力；macOS 跳过不计为真实协议通过。最终独立整分支审查与修正结果在交付前补入本记录。

四组合恢复文件的 SHA-256：

```text
0c1b9f9919b72aa1f29b0bada0667920f2413e1a0ba649212c3859903802ac96
```

原始证据存于 [本次验收目录](2027-01-01-rclone-composition/)：

- [Linux 套件](2027-01-01-rclone-composition/task-8-linux-suite.log)、[macOS 套件](2027-01-01-rclone-composition/task-8-mac-final.log)、[Python](2027-01-01-rclone-composition/task-8-python.log)。
- [源码真实组合恢复](2027-01-01-rclone-composition/task-8-real-rclone.log)、[实际 FPK 真实组合恢复](2027-01-01-rclone-composition/task-8-packaged-real.log)、[真实协议](2027-01-01-rclone-composition/task-8-protocols.log)。
- [源码真实目录浏览](2027-01-01-rclone-composition/task-8-real-browse.log)、[实际 FPK 目录浏览](2027-01-01-rclone-composition/task-8-packaged-browse.log)。
- [实际 FPK HTTP](2027-01-01-rclone-composition/task-8-packaged-ui.log)、[HTTPS](2027-01-01-rclone-composition/task-8-packaged-ui-https.log)、[LAN 回归](2027-01-01-rclone-composition/task-8-lan-ui.log)。

![依赖图桌面](2027-01-01-rclone-composition/rclone-composition-graph-desktop.png)

[窄屏图截图](2027-01-01-rclone-composition/rclone-composition-graph-mobile.png)

## 关键兼容检查

- 新建默认 SMB，下拉保留四种独立后端；导入来源仍是粘贴文本、上传文件、个人配置、NAS 文件、局域网发现，默认个人配置。没有新增“手动填写 Remote”入口。
- 导入集合由显式 names 决定；未选择的同名来源条目不替换当前依赖。循环、缺失、同名确认和 revision 在原子写入前验证。来源 token 的绑定和过期保护保留。
- 普通认证按完整当前注册表中的同名叶节点逐一匹配刷新；即使根已改指其他 Remote，历史叶仍可刷新。历史引用、完整段和 crypt 密码/盐保留。
- 当前依赖不完整时新备份在 CLI 启动前拒绝；完整历史快照仍能读取恢复点。配置变化与 SQLite 同步中断后重复同步不重复生成代次。
- 运行与浏览均使用私有完整闭包，SFTP 主机密钥覆盖所有叶；无关秘密不进入所选快照，运行中不改读可变全局配置。
- combine 真实子路径浏览要求 `name:path`；独立后端保留既有 `name:/path`。锁定 Duplicity 自行规范化 rclone URL，因此 Target 请求和执行 URL 不变。

## 环境与实施调整

本机原有 `rfb-p0` VM 处于 Broken 状态，本次创建临时隔离 Linux VM/容器，未修复或改动原 VM。使用锁定 rclone 1.76.1、Duplicity 3.2.2、官方 fnpack 1.3.4 和现有依赖锁文件。

最初 qemu 的 worker 版本查询触发 RCU 崩溃；系统 Rosetta 可通过官方 Lima 启用，Colima 自身的安装检测不准确。Rosetta 在 `/proc/<pid>/exe` 报告其解释器路径，测试容器只读挂载系统 Rosetta 目录后，原进程身份校验和监督器 14/14 通过。未放宽任何产品安全检查。首次失败或被中断的环境运行不计为通过。

一次未显式指定 profile 的 `colima stop --force` 被自动审批拒绝，原因是目标可能不明确、可能影响用户 VM。后续只读核实任务 VM 的 profile、创建时间和临时 Lima 路径后，改用明确目标的正常停止；未执行该强制停止命令。

实施调整及可能影响：

1. 中文消息实际位于 `src/backup-api.mjs`，沿用该映射；映射遗漏会影响错误提示，浏览器用例覆盖。
2. 浏览器曾经从 model 引入共享路径函数；拆出 `backup-target-fields.mjs` 并保留原 re-export，避免将服务端 crypto 带入浏览器。导出遗漏会破坏路径/名称，双构建与模型回归覆盖。
3. Remote 验收接入实际已有的 `check-rclone-imports.mjs`；通用浏览器/parity 脚本同步主干已有的折叠选项、后台执行、恢复任务、时间和草稿保留行为。脚本接线或断言不足会漏测旧流程，HTTP/HTTPS 原界面回归保持。
4. combine 的浏览路径修复由真实失败和回归验证；不更改用户 Target 路径，避免改变既有独立后端含义。

FPK 仅为本地未签名验收制品，不作发布或生产部署。最终审查后如产品代码改变，制品与关联验证会重新生成并记录。

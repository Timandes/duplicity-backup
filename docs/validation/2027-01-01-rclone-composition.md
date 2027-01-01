# 组合 Remote 与依赖图验收

范围：crypt、alias、union、combine；Target 继续选择一个 Remote 和逻辑路径。数据库版本仍为 2，表、外键和 E&R 不变；引用只保存在 rclone 原生字段，依赖图按配置推导。

实现分支：`feature/rclone-composition`，基线 main `3db51fb`。设计和任务见 [设计](../superpowers/specs/2027-01-01-rclone-composition-design.md)、[计划](../superpowers/plans/2027-01-01-rclone-composition.md)。生产 NAS、真实业务配置和远端备份未被访问或修改。

## 结果与证据

| 验证 | 结果 |
| --- | --- |
| macOS Node 22.23.3，`npm test` | 296 项：242 通过、54 条件跳过、0 失败 |
| Linux Node 22.24.0，`node --test --test-concurrency=1` | 302 项：298 通过、4 条件跳过、0 失败 |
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

Linux 条件跳过涉及非 Linux 分支及容器未授权的挂载能力；macOS 跳过不计为真实协议通过。整分支独立审查发现的两项严重问题及七项重要问题均已修复，以失败回归→通过及完整套件验证；按 Native 流程未发起第二轮审查。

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

FPK 仅为本地未签名验收制品，不作发布或生产部署。审查修复后已重新构建 Docker 测试镜像和实际 FPK，并重新执行源码真实恢复/协议、实际 FPK 真实恢复/目录及 HTTP/HTTPS 页面验证。最终 FPK SHA-256：`f435c17b5118eb6106d15008e318902ee8b9299436898a477250dc537c3c4f3e`。


## 独立审查修复

审查范围为 main `3db51fb` 至 `c0de9f8`，由新上下文 reviewer `composition_final_review` 完成。按影响重新分级后，一次修复以下问题：

| 问题 | 修复与回归 |
| --- | --- |
| 旧独立后端空 env_auth、较长凭据不兼容 | 保留原读取边界，覆盖迁移、初始化、重启、历史读取；新表单输入限制保留 |
| 主机密钥展开或历史凭据刷新导致逻辑快照超过 64KiB | 写注册表前验证当前闭包及历史候选；超限原子拒绝。已有超限私有快照允许启动并通过正常编辑修复；外部导入仍严格限长 |
| 当前凭据不完整导致历史恢复入口禁用 | 新备份仍拒绝；历史恢复点与恢复任务使用冻结代次 |
| 组合引用缺失或空白被接收 | 导入前拒绝，文件保持原状 |
| 循环与缺失引用反复展开 | 去重且只合并已完成节点，循环及长链测试通过 |
| union cache_time、等价引用引号改变代次 | 规范化解析后的引用；缓存时长不计入数据身份 |
| constructor 等 Remote 名称破坏导入确认 | 依赖选择使用无原型字典；真实浏览器导入通过 |
| 依赖图与未保存草稿弹窗互相 inert | 先完成既有草稿确认再打开图；继续编辑、放弃、选择、刷新、关闭均通过 |
| CI 首批真实测试使用发行版 rclone | 哈希锁定安装提前到全部源码与 FPK 检查之前；增加顺序回归测试 |

[纯逻辑失败记录](2027-01-01-rclone-composition/final-pure-red.log) / [通过记录](2027-01-01-rclone-composition/final-pure-green.log)，[快照失败记录](2027-01-01-rclone-composition/final-size-red.log) / [通过记录](2027-01-01-rclone-composition/final-size-green.log)，[CI 失败记录](2027-01-01-rclone-composition/final-ci-red.log) / [通过记录](2027-01-01-rclone-composition/final-ci-green.log)。界面问题分别记录于 [历史入口](2027-01-01-rclone-composition/final-history-ui-red.log)、[草稿/图](2027-01-01-rclone-composition/final-graph-ui-red.log)、[特殊名称](2027-01-01-rclone-composition/final-prototype-ui-red.log)，通过结果见实际 FPK HTTP/HTTPS 日志。

暂缓两项轻微问题：导入确认页的 readiness 标签仍以来源预览为准，最终同名依赖复用选择可能令标签滞后，提交时后端正确校验；每次同步仍分析全部根，800 节点探测约 446ms，按 revision 缓存及按需闭包留待后续优化。

审查保留事项：独立 reviewer 未再次运行重型 Docker/FPK/浏览器检查，由执行者的真实记录提供证据；未穷举极端单位、后缀和平台的全部 rclone 选项，维持受控选项范围；combine 不自动选择可写映射，Target 应指定映射子目录，根目录可能无法备份。这些边界不改变已批准的 Target 使用方式。

测试结束后已移除本任务的三个临时容器和 dbcomp-network，并通过明确的临时 LIMA_HOME 正常停止任务 VM。原 rfb-p0 未改动。工作树、本地 FPK 和未入库执行工作区保留；后者按 finishing 技能的未提交文件保护规则不自动删除，代价是占用本地磁盘。临时 VM 磁盘也保持停止状态，便于复现。

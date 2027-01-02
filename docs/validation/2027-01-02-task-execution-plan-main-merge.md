# Task 执行计划合并到 main 的集成验证

用户明确授权删除 feature 工作树中未跟踪的 `.DS_Store`，并将 `feature/task-execution-plan` 合并到 main 后推送。

合并前 main 与 origin/main 均为 `067129a3051060ed71f9f48d7feacb3354ffeccf`，feature 为 `d4b1096`，共同基线 `c823560`。main 已包含 OpenWrt SSH 类别配置功能；本次保留其全部实现，解决 automation、store、workflow 和运行详情的文本冲突，没有以任一分支整文件覆盖另一分支。

## 必要的执行入口适配

- 来源和目标 SSH 身份继续参与代次身份，访问凭据不纳入内容身份；保留 OpenWrt 错误分类、设备指纹、预览令牌、恢复记录与运行不确定状态。
- SSH 类别来源是既有 `OPENWRT_LIMIT = 4 MiB` 的有界控制配置，不是尺寸不确定的文件资源。流式目标惰性接收控制 entries，PutStream 不可用时连 SSH 采集也不启动。
- 原生 Duplicity 对类别配置使用有界控制快照作为引擎路径输入；快照沿用 Node FD / Python 逐次读取保护，临时来源身份显式允许变化，以保留逻辑同类别的增量语义。普通原目录仍不允许 source mismatch，不恢复普通来源副本或节点间产物。
- 控制快照 JSON 在写入之前检查 4 MiB 上限。计划资源明确标注 bounded-control、snapshot/apply 操作、控制包工作文件和实际参数，SSH 凭据不进入预览。
- OpenWrt 确认式恢复只接收相同类别来源代次的恢复点，在现有有界包校验与预览机制中恢复控制包，再重新检查包摘要、目标摘要、指纹和一次性确认后应用；不把任意目录仓库落地成通用中转树。
- 普通原目录/文件直接执行与流式目录链仍使用已审阅的执行器，不经过旧来源复制或文件处理 API。

先观察直接合并后的 OpenWrt 恢复测试和 SSH 计划编译失败，再完成上述适配。新增回归覆盖有界类别来源、暂时路径身份与 FD、同类别恢复能力、未知长度目标拒绝前零 SSH 采集。

## 合并结果验证

- macOS Node：524 项，452 通过、72 条件跳过、0 失败。
- 非 root Linux ARM64 Node：530 项，522 通过、8 条件跳过、0 失败。
- macOS Python：38 项，35 通过、3 Linux 条件跳过；Linux Python：38 项全部通过。
- 普通及 fnOS Vite 构建通过。
- OpenWrt UI：两类来源/目标表单、必填校验、秘密保留、只读测试、空类别确认式恢复通过。
- 执行计划桌面/移动端预览与脱敏、canonical 来源/处理链/目标与配置恢复浏览器验收通过。
- `scripts/check-direct-openwrt.mjs`：真实 Duplicity 3.2.2 + 同源 Python worker，实际受保护 FD 控制来源、全量/增量、精确历史点恢复、一次性确认及无 operations 残留通过。SSH 传输使用明确注入的内存合成端点，没有联系真实路由器。该检查接入 Docker 检查和手动 FPK 流程的源码/解包阶段，并遵守 DB_MODULE_ROOT。

Linux 使用专用临时 ARM64 容器及先前缓存的依赖，不将其冒充最终 amd64 制品或实际路由器验收。本次没有修改或执行生产 NAS 备份脚本。main 推送会按仓库现有工作流触发 CI；推送结果另在最终回复报告。

## 合并适配的独立检查

针对两父提交与最终暂存区的新增适配做只读检查，没有再次整分支审阅。检查确认控制包写前上限、FD 与 source mismatch 的独立控制、同类别来源限制、一次性确认/摘要/指纹以及四处冲突解决保留两侧行为，未发现新增 Critical/Important。定向 Node 20 项通过、1 Linux 条件跳过；未解决冲突和暂存差异检查为空。最终完整回归采用上文所列合并文件树，检查未修改代码。

# 用户显式请求的整分支代码审阅

用户在首轮实施完成后显式调用 `superpowers:requesting-code-review`。按该技能派出新的独立、只读审阅者，未传递会话历史，只提供需求、规格、计划、验收资料与固定提交范围。

受审范围：`c823560dd4a1961cc5e50aac8716575571dc6d40..888067d28abf9c98d6773069596e30e7c786e2f7`，53 个文件。审阅者没有修改工作树、派出其他代理、访问生产 NAS 或操作 Git 分支。

## 独立审阅结论

原始结论为 **With fixes**：Critical 0 项、Important 2 项、Minor 0 项。

审阅确认了冻结代次与访问凭据的分离、描述符来源访问、最终对象发布、远端完成标记和 checkpoint 后保留的设计。独立运行核心 Node 测试 31 项，30 通过、1 项 Linux 条件跳过。

### Important 1：解密复合链过早读取并遗留转换资源

受审代码位置：`backup-stream-codecs.mjs:79,92,103`，`backup-executor.mjs:34`。

合法链 `archive-pack → encryption-encrypt → gzip-compress → gzip-decompress → encryption-decrypt` 会在构建转换时读取解密头，进而启动 gzip 管道。目标尚未执行 PutStream 检查或成功打开，就可能已读取来源。审阅复现了提前读取 5 个 64 KiB 块；随后拒绝目标，来源生成器 finally 没有执行。仅对未开始的输出 generator 调用 return 也无法关闭此前打开的上游。

修正：构建阶段只计算输出能力，完整转换初始化延迟到目标第一次消费；每条转换链拥有独立取消作用域和显式 close，登记并等待全部已启动资源关闭，解密头读取器可独立关闭并清理密钥。执行器在 finally 中等待关闭后才返回，避免提前释放执行槽。

回归：先观察原实现读取 5 块、期望 0 块的失败；修正后覆盖 PutStream 拒绝前零来源读取、目标消费中失败且未自行 return 时仍完成来源 finally、取消及关闭后读取计数不再增长、外层加密头已输出而内层解密输出尚未开始时的完整关闭，以及受限堆往返。

### Important 2：合法 files→files 目录链被错误拒绝

受审代码位置：`backup-execution-plan.mjs:24-26`，`backup-executor.mjs:33`。

Store/UI 仍允许保存 `directory → archive-pack → archive-unpack → create-new directory`；旧处理器可往返原文件，新编译器却拒绝所有包含非 NOP 的目录目标任务。这不是原生 Duplicity 多根视图限制，且可以有界流式执行。

修正：根据最终 files 能力编译目录目标，将转换后的 entries 直接交给原有 writeEntries 和目标盘私有最终目录；保留所有步骤完成、认证通过后才无覆盖发布的边界。不增加来源副本、完整中间包或恢复后第二份树。

回归：先观察合法链编译失败；修正后验证编译器及执行器组合。非 root Linux 使用真实文件完成 pack→unpack 和 pack→encrypt→decrypt→unpack，文件内容为 hello；错误解密口令导致失败、不发布目标，应用 operations 无内容残留。

## 修正后验证

- macOS Node：496 项，425 通过、71 条件跳过、0 失败。
- 非 root Linux ARM64 Node：502 项，494 通过、8 条件跳过、0 失败。
- Python：macOS 23 项，20 通过、3 条件跳过；Linux 23 项全部通过。
- 普通及 fnOS Vite 构建通过。
- 执行计划桌面/移动端、脱敏、不支持组合和无 CLI 执行的浏览器验收通过。
- canonical 来源/处理链/目标与配置恢复浏览器验收通过。
- 实际 rclone v1.76.1 SFTP：未知长度 stdin 发布、完成标记、摘要读回、旧配置包解码与精确保留通过。缓存可执行文件 SHA-256 为 `80f1eda994a7488173c699743d6cfdb03b163ebd7ca39bb782cf0bd2bec889c0`；本轮未重新核验发行来源，旧记录混淆的对象摘要已纠正。

Linux 仍为同源 ARM64 验证，不宣称最终 amd64 Docker/FPK 已执行。修正之后没有追加第二位审阅者；上述是原审阅发现与实施者修复验证，不冒充另一次独立审阅结论。

## 审阅中明确未评估的范围及处理

1. 原生 Duplicity 多来源只读视图：用户已允许当前显式报能力错误，维持此边界。
2. 普通来源并发改写时的快照一致性：产品明确不承诺，维持原声明。
3. uid/gid、ACL 和完整元数据保真：原契约没有承诺，不增加此范围。
4. 最终 amd64 制品和生产部署：本次不执行，保留发布前验证要求。
5. 密码算法强度：仅验证标准接口的功能与格式互通，不评估算法强度。

两项 Important 均实施修正；无延期小项。feature 分支和项目内 worktree 保留，没有合并、推送或部署。

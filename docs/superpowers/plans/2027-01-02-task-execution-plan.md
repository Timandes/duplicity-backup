# Task Execution Plan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Source、Processor、Target 编译出直接读取或有背压的执行计划，禁止应用层内容暂存。

**Architecture:** 编译器只处理冻结定义与能力，执行器绑定受控来源、转换流和最终目标。Duplicity 使用原目录及读取端路径约束；流式文件目标直接发布最终对象。现有队列、代次、凭据、确认与保留不变。

**Tech Stack:** Node.js 22、Python 3.11、Duplicity 3.2.2、rclone 1.76.1、现有原生进程监管。

**Spec:** docs/superpowers/specs/2027-01-02-task-execution-plan-design.md

## Global Constraints

- 允许引擎必要工作文件，禁止应用层来源副本和中间内容产物。
- 不通过 shell 拼接执行配置，不增加特权或挂载，不修改生产 NAS。
- 保留旧 DBPK v1/JSON 配置包、仓库路径与历史恢复兼容。
- 不支持的组合在读取用户内容之前明确失败。
- 全部工作在 feature/task-execution-plan，英文 Conventional Commits，无 Co-Authored-By。

## Review Focus

- 大于工作盘/内存的未知长度输入：内容不物化，慢目标传播背压。
- 根目录及子目录被替换为链接：读取端拒绝外逃，不能只做前检。
- 上游失败而下游已写部分目标：不发布成功、不清理旧版本。
- 多来源或恢复后转换无法直接适配：启动前能力错误，无暂存回退。
- 历史不同口令与原格式：仍可恢复/接管，未改变存储身份。

---

### Task 1: 编译冻结任务为执行计划

**Files:** Create `backup-execution-plan.mjs`, `backup-execution-plan.test.mjs`.
**Interfaces:** `compileExecutionPlan(generation, {forceFull, sourceGeneration})` 返回脱敏描述和私有冻结定义。Source/Processor/Target 贡献必须完整，计划区分 native-backup、native-restore、stream、tree-copy；不支持多来源 native 与恢复后转换。

- [ ] 写测试：单目录 Duplicity 的资源/命令贡献，流节点顺序，敏感值不序列化，不兼容组合在任何读写前失败。
- [ ] `node --test backup-execution-plan.test.mjs`，先确认失败。
- [ ] 实现纯编译器及节点类型/能力验证。
- [ ] 同命令应全部通过；提交 `feat(execution): compile task definitions into execution plans`。

### Task 2: 安全原始来源与直接引擎读取

**Files:** Create `backup-direct-source.mjs`, `backup-direct-source.test.mjs`, `packages/runtime/app/worker/direct_source.py`; Modify engine、worker、runtime 打包。
**Interfaces:** `openDirectSource(root, relative, authorize, ctx)` 提供 root/FD、惰性 entries、受约束 open 与 verify/close；引擎接收原始 sourceFd 和 sourceCheck。

- [ ] 测试原目录无复制、每次读取授权、链接/硬链接/特殊文件、取消、子目录替换。
- [ ] 先运行并观察缺失能力失败，再实现 descriptor 锚定遍历和 Python 原生 Path 读取约束。
- [ ] 明确稳定来源身份，使用实际原目录作为 CLI 参数，描述符仅作读取约束。
- [ ] 测试 Node 与 Python 约束，更新打包必需文件；提交。

### Task 3: 流式转换与最终目标

**Files:** Create `backup-stream-codecs.mjs`, `backup-stream-codecs.test.mjs`, `backup-execution-targets.mjs`; Modify file transport/probe、原子输出边界。
**Interfaces:** codec 使用惰性 iterable/open，无全量输入；目标 `writeStream`、`writeTree`、`restoreInto` 直接消费并确认。旧格式控制数据仍限定大小。

- [ ] 写未知长度、多块 JSON/base64 兼容、压缩/认证往返、上游失败和慢目标背压测试，先失败。
- [ ] 实现流式编解码，旧格式读取，源授权与有界缓冲；复用现有密钥派生与标准 Node crypto，不改变密码算法。
- [ ] 目标端一次写入最终对象；远端直接 stdin 上传，确认后发布；本地同对象提交，不生成来源副本。
- [ ] 校验所有流错误、取消、目标失败不产生成功回执；提交。

### Task 4: Workflow 接入与直接恢复

**Files:** Create `backup-executor.mjs`, `backup-executor.test.mjs`; Modify workflow、gateway、UI 错误说明及现有测试。
**Interfaces:** `executePlan(plan, ctx, services)` 绑定前面三项接口，返回确认回执；Workflow 保持 checkpoint 后保留语义。

- [ ] 写集成测试：原 sourcePath 直达引擎、无工作目录内容、直接恢复、多来源拒绝、失败停止与授权撤回；先失败。
- [ ] 生产 Task 执行改用编译器/执行器，不再调用 stageSource/process artifact/read restored。
- [ ] 添加管理员、CSRF、instance/revision 保护的脱敏计划预览。
- [ ] 更新旧注入测试为新执行契约，保留原来安全断言；运行完整 Node/Python 测试并提交。

### Task 5: 真实验证、文档与整分支审阅

**Files:** Create `scripts/check-direct-execution.mjs`, validation record; Modify README/spec/status.
**Interfaces:** 真实 Linux Duplicity / rclone 闭环，无模拟成功替代实际结果。

- [ ] 在隔离 Linux 环境验证全量、增量、不同口令历史、直接恢复、symlink 交换、内存/工作盘受限与失败无 prune。
- [ ] `npm test`, Python unittest, `npm run build`；已有相关真实验收也必须通过。
- [ ] 完成 fresh-context 整分支代码审阅，修复重要问题并补 RED→GREEN 回归。
- [ ] 提交最终实现与验证记录，保留 feature 分支，不自动合并/推送/部署。

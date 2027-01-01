# rclone 独立连接测试进展交接

日期：2026-12-30。

## 工作区与来源

- 当前功能分支：`feature/rclone-remote-test`。
- 工作树：项目内 `.worktrees/rclone-remote-test`，已关联到当前 Codex 会话。
- 起点：`6cb2b1d29cee89534c15cb1f8afcb7f8bb3775df`，包含 main `bfad2ae` 及已提交的设计文档。
- 原 `feature/rclone-connection-test` 工作树保留；原主工作树的 `feature/standalone-duplicity-backup` 未切换。

## 用户要求与已选方案

1. Remote 列表“配置状态”中的“可用”改为“配置检查通过”，只表示本地配置检查结果。
2. 为已保存的 rclone Remote 增加独立“测试连接”，不要求先创建备份目标或任务。
3. 用户已明确选择方案 2：允许填写测试路径，默认根目录。
4. 界面与测试能力的具体设计见 [短设计](../specs/2026-12-30-rclone-connection-test-design.md)。

## 当前完成情况

- 已查阅知识库和独立版应用实现，确认现有备份目标测试依赖 Duplicity，独立 Remote 测试宜直接调用 rclone。
- 短设计已提交，包含只读目录列举、30 秒总超时建议、配置版本校验、结果清除规则及 fnOS/Docker 入口验收范围。
- 用户现已明确确认设计，并授权编写实现计划及开发；此前环境迁移消息不作为设计批准。
- 实现计划、probe、工作流/API 和独立连接面板均已实现；本机、浏览器、完整 Linux 及四协议验收通过，结果见 docs/validation/2026-12-30-rclone-connection-test.md。独立审查的三项 Important 已修复并重跑验证，非阻塞浏览器专项断言建议见验收记录。尚未发布或部署。

## 后续步骤

1. 保留已完成的功能分支和隔离工作树。
2. 后续按用户指示合并、推送或部署；本轮没有执行这些操作。

## 约束

- 中文沟通；提交采用英文 Conventional Commits，禁止 `Co-Authored-By`。
- 分支使用 git flow 命名；工作树只放项目内。沙箱拒绝创建工作树时申请提权，不回退到原目录实现。
- 代码设计、计划和交接文档留在仓库；知识资料优先查阅 `/Users/timandes/Documents/LLMKB`，不写 `.Codex/memory`。

## 环境与基线

- Node.js `v22.23.3`，npm `10.9.9`。
- `npm ci` 已按锁文件安装 83 个包，未修改依赖清单或锁文件。
- `npm test` 基线通过：199 项测试，146 通过、53 条件跳过、0 失败。macOS 的条件跳过不能替代最终 Linux 验收。
- 首次在沙箱内运行因本地端口和 Unix socket 的 `listen EPERM` 出现 18 项失败；提权重跑完整基线后全部消除。未通过修改代码绕开测试。

# Duplicity Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 实现已批准的独立 Duplicity Backup，完成真实引擎测试及可重复的镜像发布流程。

**Architecture:** 保留最新 Duplicity 代码与目标/代次模型；共享模块补充持久异步任务、Proxmox 调度和完整链保留。Docker 适配单独注入挂载授权、运行身份及锁定运行环境。

**Tech Stack:** Node.js 22.13+、React、SQLite、node-cron、Duplicity 3.2.2、Python、Linux C helpers、Docker。

**Spec:** `docs/superpowers/specs/2026-12-29-duplicity-backup-design.md`

## Global Constraints

- 生产 linux/amd64，Node.js 22.13+，Duplicity 3.2.2；非 root，私有状态0700/0600。
- 默认保留全部，禁止逐点破坏增量链；仅原生链清理，恢复绝不覆盖。
- 保留共享代码相对路径；容器差异在 docker/；来源仓库只读。
- 分支 feature/standalone-duplicity-backup；英文 Conventional Commits；禁止 Co-Authored-By。
- 用户已批准直接实施；连续执行，不重复请求计划批准，不推送未授权远端。

## Review Focus

- 已受理执行不受浏览器断开影响；stop/replace 等待后代退出。
- 来源撤权后仍能读取旧点和恢复；执行重新核验目录权限。
- 凭据更新和旧代次身份隔离；活动执行配置不可漂移。
- 远端变更使删除预览失效；失败不能伪报清理成功。
- 旧库升级保留UUID/口令/代次；重建不补跑中断请求。

### Task 1: 锁定基线与独立构建
**Files:** 原跟踪文件；docker/upstream.json；package.json；.gitignore。
**Interfaces:** 保留 createStore/createWorkflow/createEngine 工厂及原路径。
- [x] 导入555f547跟踪源码，记录来源；安装锁定依赖。
- [x] 执行原 Node/Python 测试与两种前端构建，记录平台跳过。
- [x] 提交基线及计划。

### Task 2: 持久任务与迁移
**Files:** backup-store.mjs、backup-model.mjs、backup-retention.mjs、backup-standalone.test.mjs。
**Interfaces:** store 保存 type/schedule/execution/retention/settings/run；恢复固定 generationId/point/sourceTaskId。
- [x] 写测试：schema1备份迁移、默认keep-all、独立恢复引用保护、重启中断；先运行失败。
- [x] 实现模型校验、迁移及任务revision/执行身份；保持旧API兼容。
- [x] 测试通过并提交。

### Task 3: 后台执行与调度
**Files:** backup-automation.mjs、backup-schedule.mjs、backup-cron-adapter.mjs、backup-workflow.mjs、backup-gateway.mjs。
**Interfaces:** submit(uid,id,body) 返回持久run；stopRun；saveSchedule；settings；执行持有代次锁。
- [x] 写行为测试：后台受理/浏览器断开、跨任务并发、FIFO/skip/replace、超时、重启不补跑。
- [x] 移植成熟的计划解析/时区预览，增加后台执行队列，拆除全局执行锁，保留元数据互斥。
- [x] 验证同代次锁和原执行/恢复回归，提交。

### Task 4: 原生完整链保留
**Files:** backup-retention.mjs、backup-engine.mjs、packages/runtime/app/worker/gui_worker.py、backup-workflow.mjs。
**Interfaces:** previewRetention/cleanRetention；版本机器帧；成功备份后清理结果单独记录。
- [x] 写失败测试：规则严格校验、预览不传force、清理后重新核验、陈旧预览拒绝、清理失败保留备份成功。
- [x] worker 调用原生chain选择输出机器结果；引擎/工作流冻结策略与远端摘要，保留最新链。
- [x] Python及Node测试通过并提交。

### Task 5: 产品交互对齐
**Files:** src/backup-app.jsx、backup-panels.jsx、backup-ui.jsx、backup-automation.jsx、backup-api.mjs、backup-app.css。
**Interfaces:** API异步run、schedule/settings/retention、恢复任务创建。
- [x] 增加用户流程测试，确认原UI缺少异步/调度/独立恢复/链保留。
- [x] 沿用参考布局，唯一来源/目标自动选择；补充任务筛选、调度/执行设置/保留、后台状态及浏览器本地时间。
- [x] 构建及浏览器流程/窄屏验证，提交。

### Task 6: 容器运行和制品
**Files:** docker/runtime.mjs、mounts.mjs、authorization.mjs、proxy.mjs、Dockerfile、compose.yaml、check.sh、tests/。
**Interfaces:** 非root /data、/shares，私有gateway；健康状态包含scheduler；内置锁定引擎/rclone。
- [x] 为适配写失败测试；移植Proxmox挂载/代理及运行边界，适配Duplicity入口。
- [x] 构建实际amd64制品，测试源码及真实全量/增量/GPG/恢复/链清理/调度/重建。
- [x] 隔离网络后端验收及停止/单实例/权限边界验证，提交。

### Task 7: 发布与最终审阅
**Files:** .github/workflows/docker.yml、README.md、CHANGELOG.md、docs/validation/、docs/backport.md。
**Interfaces:** 分支/PR验收，main latest与版本tag发布同一个已测镜像；不要求fnpack。
- [x] 编写CI和独立发布说明、回移植清单、实际验收记录。
- [x] 全量测试及构建通过；检查上下文排除私有数据、许可证及来源。
- [x] 按executing-plans要求独立整分支审阅；关键问题一次RED→GREEN修正，复跑受影响及全套检查。
- [x] 提交最终结果，报告分支、真实测试和远端发布状态。

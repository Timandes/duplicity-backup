# 回移植到 fnos-duplicity-backup

共享代码基线：`555f547f3995bfa0da7009d158bf364353a00627`，源为个人 rclone 配置导入分支。产品参照：proxmox-backup `920eedb5f5b01684c31e33e417d19e79bb47fcb0`。

## 需要同步

- `backup-model.mjs`、`backup-store.mjs`：schema2、备份/恢复任务、执行及计划revision、settings、持久队列状态、schema1私有迁移副本。
- `backup-schedule.mjs`、`backup-cron-adapter.mjs`、`backup-automation.mjs`：锁定 node-cron4.6.0、Cron/IANA/DST、后台受理/停止/超时/排队及重启行为。
- `backup-workflow.mjs`、`backup-engine.mjs`、`backup-retention.mjs`：按代次互斥、原生完整链保留、机器帧、远端变化确认、备份成功检查点和清理警告。
- `packages/runtime/app/worker/gui_worker.py`：保留严格manifest校验，增加原生链选择机器帧及删除前摘要核验。普通duplicity入口保持原功能。
- `backup-gateway.mjs`、`src/`：新路由与调度/执行/保留/恢复任务交互；不再把浏览器断开与已受理任务生命周期绑定。
- `backup-files.mjs`：采用参考项目的 EXDEV 重试策略；即使两个挂载点 `st_dev` 相同，重命名失败后也必须经目标私有工作区复制、原子禁止覆盖发布，不能降级为覆盖复制。
- 新增和修改的 Node/Python 测试、`scripts/check-standalone-ui.mjs`、真实引擎验收脚本。

## 平台接线

fnOS 使用原有可信网关UID、共享授权、受限个人配置helper和生命周期。Docker 用依赖注入提供目录授权与固定运行UID；容器专用文件 `docker/`、`.dockerignore`、独立GHCR工作流不要作为fnOS运行依赖。

`createWorkflow` 默认 `personalImport=true`；fnOS保留默认的个人配置reader，`createRcloneSources`默认UID范围1000–65533。Docker注入`personalImport=false`及仅挂载目录导入的reader，并允许有效非root UID（包括大于65535的UID）。不要在fnOS取消个人配置读取权限保护。

Docker从镜像提供rclone；fnOS继续检测系统rclone。不要把Docker的无登录代理用于fnOS公开入口。HTTP同源/CSRF、管理员校验及私有socket保持。

## 迁移与构建

schema1在启动迁移前复制`backup.sqlite.v1.bak`，0600，原任务默认手动/保留全部。备份须停服务保存完整应用数据；回退需恢复旧库及对应配置，不能让旧程序读取schema2。

新增依赖`node-cron:4.6.0`必须连同package-lock移植。Linux原生helpers沿用已有源文件与构建方式；Docker不带个人配置setuid helper，fnOS仍按原权限模型构建与准备。

独立镜像版本见`docker/version.json`，不覆盖fnOS版本。本项目保留的FPK脚本仅供后续回移植参考；同步新模块时须更新其打包文件清单、manifest版本和相应打包测试，再运行实际FPK验收。

## 回移植验收

在隔离数据验证schema1迁移、当前/历史代次GPG恢复、个人配置预览及重新校验、调度/停止/超时/并发、完整链预览/清理和重启。fnOS需另测共享撤权与运行中升级，不能用Docker测试结果替代。

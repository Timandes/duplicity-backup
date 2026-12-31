# SMB LAN Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现已批准 demo 中的第五个导入 tab，以真实自动发现及有限网段扫描创建 SMB Remote。

**Architecture:** 独立网络模块负责 IPv4／网关推断、无凭据 SMB negotiate、mDNS／WS-Discovery；扫描服务持有一轮后台任务及上轮内存快照。workflow／gateway 暴露管理 API，React 局部轮询并复用 Remote 表单与保存接口，不占用备份锁。

**Tech Stack:** Node.js 22、node:net／node:dgram、dns-packet 5.6.1、saxes 6.0.0、React 19、现有 Vite／node:test／Docker 工具链。

**Spec:** `docs/superpowers/specs/2026-12-31-smb-lan-discovery-design.md`

## Global Constraints

- 在现有 `feature/smb-lan-discovery` worktree 实施；使用英文 Conventional Commits，禁止 Co-Authored-By。
- 自动发现 5 秒，探测总超时 2 秒，共用最大并发 64；首版 IPv4 /16 至 /32，端口 1–65535。
- 进入页面不发送探测，后台完整扫描一次，显式停止取消在途任务；结果保留当前轮和上轮，应用重启不恢复。
- 管理员身份、同源／CSRF、秘密不回显、私有配置 revision 规则延用；扫描与备份调度互不占锁。
- Docker bridge 不推断宿主 LAN；使用 `DB_LAN_CIDR` 与 `DB_NETWORK_MODE=bridge|host`，可选 host Compose 保留回环监听默认。
- 不改变真实 NAS、现有部署或其他开发分支。不对未明确选定的 LAN 进行验收扫描。

## Review Focus

- CIDR 首尾地址、/31／/32 和输入类型：总数、规范化及边界准确，非法参数在网络活动前拒绝（Task 1）。
- 服务公告跨包、恶意 DNS 指针／XML、跨网段目标：受限解析、关联响应、过滤地址，不读取 metadata 或 TXT 凭据（Task 2）。
- 取消与迟到响应、失败后重扫：关闭所有在途 socket，旧轮次不能改写新结果，最多两轮快照（Task 3）。
- 多浏览器与请求断开：重复开始返回同一轮次，旧 ID 停止不能终止新轮次，浏览器离开不取消（Task 4）。
- React 草稿、刷新、失效 revision 和窄屏：普通导入保持可用，连接草稿保留，轮询失败可恢复，密码不进持久存储（Task 5）。

---

### Task 1: IPv4、网关与 SMB 协议探测

**Files:** Create `backup-lan-network.mjs`, `backup-smb-probe.mjs`, `backup-lan-network.test.mjs`, `backup-smb-probe.test.mjs`.

**Interfaces:** `parseCidr(string) -> {cidr,base,prefix,first,last,total}`；`ipv4Number(string)`／`ipv4Address(number)`；`networkDefaults({mode,cidr,readRoutes,interfaces}) -> Promise<{cidr,gateway,interface,source,mode}>`；`probeSmb({host,port,signal,timeoutMs=2000}) -> Promise<boolean>`。

- [ ] 写失败用例：/24 为 254 地址，/31 为 2，/32 为 1；/15、非规范 IP、非数字端口拒绝；掩码及 metric 选择；bridge 空默认，配置覆盖优先。
- [ ] `node --test backup-lan-network.test.mjs backup-smb-probe.test.mjs` 应先因缺失模块失败。
- [ ] 实现纯 IPv4 算术、Linux `/proc/net/route` little-endian 默认路由及 `os.networkInterfaces()` 网段；无 Linux 路由时返回空默认。
- [ ] 构造 SMB2 negotiate，提出 0x0202／0x0210／0x0300／0x0302，验证 NetBIOS 长度、SMB2 头、响应标志／命令／message ID／状态及 response structure/dialect；最多 64KiB，不登录或解析认证内容。
- [ ] 使用受控 loopback TCP 服务器验证有效分段响应、HTTP 假阳性、错误结构／长度／状态、超时和取消无遗留连接；运行上述命令通过。
- [ ] 提交 `feat(discovery): add bounded SMB probes and LAN defaults`。

### Task 2: mDNS 与 WS-Discovery

**Files:** Create `backup-lan-announcements.mjs`, `backup-lan-announcements.test.mjs`; modify `package.json`, `package-lock.json`, `.dockerignore`, `docker/Dockerfile.dockerignore`.

**Interfaces:** `discoverAnnouncements({network,port,signal,onCandidate,onWarning,durationMs=5000}) -> Promise<void>`；候选 `{host,port,name?,source:'mdns'|'wsd'}`。可测试纯解码器 `createMdnsCandidates(onCandidate,query)`、`parseWsdCandidates(buffer,{messageId,address,port})`。

- [ ] 写失败用例：跨包 PTR→SRV→A 合并、多地址、非标准端口、重复候选、无效指针／记录数、DOCTYPE／无关 RelatesTo 和越界 XAddr。
- [ ] 确认模块缺失失败后安装精确依赖 `npm install --save-exact dns-packet@5.6.1 saxes@6.0.0`；不改既有版本。
- [ ] 实现受限 DNS 解码及后续 SRV／A 查询；WS-Discovery SAX 解析仅提取 ProbeMatch 及地址／名称，不支持实体或外部 metadata。过滤交由 Task 3 再核验。
- [ ] 实现 UDP multicast 生命周期、接口选择、5 秒结束、abort／error 清理；响应／查询数量及尺寸上限，异常为非致命提示。
- [ ] `node --test backup-lan-announcements.test.mjs` 通过，`node docker/fetch-npm.mjs` 下载校验依赖，`node docker/context.mjs` 更新受控上下文。
- [ ] 提交 `feat(discovery): discover SMB candidates over mDNS and WSD`。

### Task 3: 后台扫描任务

**Files:** Create `backup-lan-discovery.mjs`, `backup-lan-discovery.test.mjs`.

**Interfaces:** `createLanDiscovery({defaults,discover,probe,concurrency=64,...networkOptions}) -> {defaults(),current(),start({cidr,port}),stop({id}),close()}`。`current()` 返回 `{job,previous}`，job 公开 `{id,cidr,port,status,processed,total,results,warnings,startedAt,finishedAt}`，结果 `{host,port,name,sources,verifiedAt}`。

- [ ] 写失败用例，覆盖过滤／去重、单轮复用、两阶段顺序、完整地址数、共享并发、停止后释放、阶段失败继续、迟到回调和上轮快照替换。
- [ ] 运行 `node --test backup-lan-discovery.test.mjs` 确认失败。
- [ ] 实现冻结输入、共享探测队列、5 秒发现后逐地址扫描、每个地址计数一次；公告端口可额外探测但不影响地址总数。队列、候选和结果均有上限。
- [ ] 停止先标 stopping，abort 并等待 worker／公告清理后 cancelled；旧扫描 ID 不能终止新轮次；close 阻止新任务，等待释放。
- [ ] 上述用例全部通过；提交 `feat(discovery): manage resumable LAN scan jobs`。

### Task 4: API 与容器集成

**Files:** Modify `backup-workflow.mjs`, `backup-gateway.mjs`, `backup-gateway.test.mjs`, `docker/runtime.mjs`, `docker/compose.yaml`, `.env.example`, `README.md`; create `docker/compose.host-network.yaml`.

**Interfaces:** `GET rclone/discovery/defaults`, `GET rclone/discovery`, `POST rclone/discovery {cidr,port}`, `POST rclone/discovery/stop {id}`；路径均相对于既有 API 前缀。gateway／workflow 接受可注入 `lanDiscovery`，默认惰性创建；runtime 传入网络模式与 CIDR。

- [ ] API 失败测试覆盖缺失管理员／CSRF／跨站、严格 body、重复开始、旧 ID 停止、请求断开及不占用现有 busy／operation 锁。
- [ ] 实现上述路由和 workflow lifecycle；只在 app.close 时关闭服务，不在 HTTP 响应关闭时停止后台扫描。
- [ ] bridge Compose 显式声明模式与可选 CIDR；独立 host 示例不含 ports，以 `DB_PORT` 实际监听、`DB_BIND_ADDRESS` 默认为回环。
- [ ] 文档说明默认值、扫描来源／限制、结果保存周期和非 root 运行；打包自动收集 `backup-*.mjs`，确认静态上下文包含新文件和新依赖。
- [ ] 运行 gateway／standalone／packaging 相关测试并提交 `feat(discovery): expose managed scan APIs and Docker networking`。

### Task 5: 第五 tab 与 SMB 创建流程

**Files:** Create `src/backup-lan-discovery.jsx`; modify `src/backup-rclone-import.jsx`, `src/backup-rclone.jsx`, `src/backup-app.jsx`, `src/backup-app.css`, `src/backup-api.mjs`, `scripts/check-rclone-ui.mjs`; create `scripts/check-lan-discovery-ui.mjs`.

**Interfaces:** `RcloneLanDiscovery({active,busy,onDirty,onSelect,onIdentityError})` 使用既有 `request`；`RcloneRemoteForm({initialFields,draft,onDraftChange,...existing})` 支持发现结果初始化及内存草稿；`RcloneImportForm` 接收 `revision,existingNames,onCreateRemote`。

- [ ] 增加浏览器验证场景／现有 tab 数断言，再实现第五 tab；不因打开 tab 自动启动探测。服务默认值与任务只在需要时读取。
- [ ] 局部开始／停止状态不触发应用全局 busy；GET 每秒最多一次，防重叠／卸载回写，错误保留已见结果并允许重试；返回来源 tab 时暂停轮询，后台扫描继续。
- [ ] 按 demo 展示自动发现／网段阶段、进度、结果与上轮标记；同 host／port 合并，选择结果进入复用表单，返回保留连接草稿与其他导入草稿。
- [ ] 保存仍经已有 action／revision／秘密保护；扫描页面不套用旧「预览导入」按钮。默认个人配置、原四 tab 行为不改。
- [ ] 构建后用真实浏览器与可注入模拟协议服务验证：输入拒绝、两阶段、停／重扫、刷新恢复、命名／密码、保存失败草稿与 revision，320／390／650／1050／1440 宽度无溢出。
- [ ] 提交 `feat(ui): add SMB discovery to rclone imports`。

### Task 6: 全链验证与交付

**Files:** Create `docs/validation/2026-12-31-smb-lan-discovery.md`; update this plan's checkboxes.

- [ ] 运行 `npm test`、`npm run build`、相关浏览器脚本；只在变更或失败后重跑相关检查。
- [ ] 使用可用本地 Docker Linux 环境执行相同协议／任务测试及现有 Linux 回归，保持所有网测为受控 fixture，不扫描生产 LAN。
- [ ] 用一个受控 SMB negotiate 服务器贯通后台 job→API→选择→保存 Remote，确认未访问共享／执行备份；检查 close 后无残留任务／socket。
- [ ] 依据 executing-plans 技能进行全分支独立审阅，处理实质问题并回归。
- [ ] 记录证据、跳过项与未验证真实 LAN 的局限；提交 `docs(discovery): record implementation validation`，向用户汇报已实现和验证范围，不自动部署或合并 main。

## Execution

用户已明确批准设计和 demo 并要求实现；采用本会话直接执行（executing-plans），不重复请求实施授权。上述范围是一项端到端功能，任务按依赖顺序实施。

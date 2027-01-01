# Composite Remote Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 支持 crypt、alias、union、combine 的配置、执行和历史恢复，并在现有 Remote 页面增加依赖图，保持 Target 和原有入口的使用方式。

**Architecture:** 引用保存在已有 rclone.conf 的原生字段中，纯逻辑模块从配置计算引用和闭包，所有运行操作使用完整、冻结的闭包快照。模型和存储区分数据映射变化与普通凭据变化，前端使用脱敏元数据展示关系，不另行持久化依赖图。

**Tech Stack:** Node.js ^22.13.0、ES modules、node:test、SQLite、React 19.3.1、SVG、Vite 6.4.6、现有 Duplicity 与 rclone 1.76.1。

**Spec:** [组合 Remote 与依赖图设计](../specs/2027-01-01-rclone-composition-design.md)

## Global Constraints

- 数据库 E&R、表和外键不变；Target 请求字段、Remote 与路径的选择方式不变；无数据库 migration。
- Remote 引用仅随 rclone 原生 `remote` / `upstreams` 保存，不新增依赖表、关系记录或图文件。
- 支持集合为 S3、SFTP、WebDAV、SMB、crypt、alias、union、combine；不扩展其他后端。
- 新建仍为默认 SMB 的四种连接表单；导入仍为独立来源流程，当前五个 Tab 和默认个人配置不变；不新增“手动填写 Remote”入口。
- 配置上限 64 KiB，Remote 名称 `[A-Za-z][A-Za-z0-9_-]{0,63}`，私有目录 0700、文件 0600，保留 revision、原子写入与来源 token 保护。
- 保留 SFTP 固定约束；crypt 的 `pass_bad_blocks`、`no_data_encryption`、`show_mapping`、`server_side_across_configs` 只接受缺省或 false，true 拒绝。
- 密码、盐及 obscure 值不回显；crypt 密码/盐参与数据身份，不自动刷新进旧代次；普通认证按同名底层连接身份刷新。
- 不增加运行依赖、不升级锁定运行环境；Docker 与 fnOS 共用业务实现；不引入 Demo mock、虚构数据或独立页面。
- 只在 `.worktrees/rclone-composition`、`feature/rclone-composition` 工作；英文 Conventional Commits，不含 Co-Authored-By；不部署生产或操作真实 NAS 数据。

## Review Focus

1. 当前根改指其他底层后，历史闭包中仍在注册表的同名连接应得到普通凭据更新，但保留旧 crypt 密码/盐。（Task 3、4）
2. 来源含有同名底层，但用户未选择替换时，应复用当前配置，不能偷偷使用来源版本；失效 revision 不能部分写入。（Task 2、6）
3. union 带引号、Unicode、空格、标记的上游以及 combine 映射必须保持顺序和含义；共享链不能重复或无限展开。（Task 1、8）
4. 包装 S3 的组合 Remote 返回空目录时，不能绕过原有存在性保护并误报“已验证存在”。（Task 5、8）
5. 运行配置写入后注册表变化、文件与 SQLite 同步间中断，以及升级前独立 Remote 的身份都不能损坏历史或重复建立代次。（Task 2、4、8）

---

## 文件与职责

| 文件 | 职责 |
| --- | --- |
| 新增 `backup-rclone-format.mjs` | 不依赖模型、fs 或子进程的配置文本解析/序列化；旧 manager 导出保持兼容 |
| 修改 `backup-rclone-schema.mjs` | 八类字段、安全约束、字段检查；独立的原四类新建列表 |
| 新增 `backup-rclone-dependencies.mjs` | 引用语法、完整性/循环分析、正反向关系和闭包 |
| 修改 `backup-rclone.mjs` | 原子导入/编辑/删除、脱敏关系元数据、闭包与私有运行/浏览快照 |
| 新增 `backup-rclone-identity.mjs`，修改 `backup-model.mjs` | 数据身份、逐底层凭据刷新、模型调用兼容；身份模块仅在服务端使用 |
| 修改 `backup-store.mjs`、`backup-workflow.mjs`、`backup-errors.mjs` | 完整注册表同步、历史保护、目标影响范围和错误消息 |
| 修改 `backup-rclone-browser.mjs`、必要时 `backup-engine.mjs` | 传递受限浏览策略，组合逻辑路径与 S3 空目录保护 |
| 修改 `src/backup-rclone-templates.mjs`、`src/backup-rclone-import.jsx` | 四种模板和原确认步骤的显式依赖选择 |
| 新增 `src/backup-rclone-import-selection.mjs` | 依赖勾选的纯状态计算，不解析第二套引用语法 |
| 修改 `src/backup-rclone-remote-form.jsx`、`src/backup-rclone-form.mjs` | 原四类新建不变，导入组合类型的原位编辑和秘密保留 |
| 新增 `src/backup-rclone-graph.jsx`、`src/backup-rclone-graph-layout.mjs` | SVG 模态和确定性布局，交互状态不持久化 |
| 修改 `src/backup-rclone.jsx`、`src/backup-app.jsx`、`src/backup-app.css` | 工具栏入口、详情/删除影响、图接线和窄屏样式 |
| 修改/新增对应 `*.test.mjs`、`scripts/check-*.mjs` | 各模块回归、真实协议、浏览器与历史恢复验收 |
| 修改 `.github/workflows/check.yml`、`.github/workflows/docker.yml`、`README.md`、既有持久 rclone 设计 | Linux/打包验证接入、最终支持范围和被取代约束说明 |

### Task 1: 建立共享字段与依赖语义

**Files:** 新增 `backup-rclone-format.mjs`、`backup-rclone-dependencies.mjs`、`backup-rclone-dependencies.test.mjs`；修改 `backup-rclone-schema.mjs`、`backup-model.mjs`、`backup-rclone.mjs`、`backup-model.test.mjs`。

**Interfaces:**
- `parseRcloneFile(input: string): Map<string, Record<string,string>>`、`serializeRclone(sections: Map): string` 移入 format；manager 继续 re-export，既有宽松预览/加密文件识别行为不变。序列化段按名称、字段按现有 type 优先规则排序，不重排字段值内部的上游。
- schema 导出 `manualRemoteTypes = ['smb','s3','sftp','webdav']`；`inspectRcloneSection(name, fields): {importable:boolean, ready:boolean, reason:string}`。字段非法与凭据待补全分开；此函数不检查其他段。
- dependencies 导出 `parseRemoteReferences(type, fields): Reference[]`，`Reference = {name:string,path:string,field:'remote'|'upstreams',mount?:string,flags:string[]}`；顺序与输入相同，primitive 返回空数组。
- `analyzeRcloneDependencies(sections: Map): Map<string, DependencyNode>`，节点为 `{dependencies:Reference[], dependents:string[], importable:boolean, ready:boolean, reason:string, missing:string[], cycle:string[]}`，只含脱敏元数据。
- `selectRcloneClosure(sections, root, {requireReady=true}={}): Map`：返回根和可达依赖的配置；结构错误、缺失、循环始终拒绝，requireReady 仅控制凭据完整性。错误码分别 `invalid_rclone_reference`、`rclone_dependency_missing`、`rclone_dependency_cycle`，普通不完整为既有 `rclone_not_ready`。
- `parseRclone(config, remote, {allowIncomplete=false}={})` 保持原返回类型，用上述字段/闭包语义校验；不允许无关非法段混入可执行配置。

- [x] **Step 1: 写失败测试。** 命名用例 `parses ordered composite references` 断言 union 的 `a:目录 b:more:ro` 返回两项且保留 ro；引用含空格时使用完整引号，组合映射断言 `资料=a:含 空格`、`archive=b:` 的 mount/path 正确。`rejects unsafe reference and invalid mapping` 覆盖本地、`:backend:`、覆盖参数、环境引用、控制字符、未闭合引号、重复目录、`.`、`..` 和含 `/` 目录；不把失败正文带入错误。
- [x] **Step 2: 写图与字段失败测试。** `propagates readiness through shared and cyclic chains` 验证四类、多层共享、孤立、自环、三节点环、缺失依赖、64 KiB 内长链以及缺密码向上传播。`keeps primitive schema compatibility` 覆盖原四类、安全规则和 manualRemoteTypes 精确四项；crypt 八个可选/高级字段、四个固定 false、未知字段、错误布尔/枚举/整数/容量拒绝。
- [x] **Step 3: 运行** `node --test backup-rclone-dependencies.test.mjs backup-model.test.mjs`，确认新行为失败且失败来自缺少实现。
- [x] **Step 4: 实现 format/schema 接口。** 移除 model 的重复字段 allowlist，使用共享字段校验。布尔/枚举/数值与策略名按设计链接的 rclone v1.76.1 源码；不将所有默认值写回。格式解析使用浏览器可用的 UTF-8 字节长度计算，避免引入 Buffer/fs 依赖。
- [x] **Step 5: 实现引用与图接口。** 单次列表分词、保留 flags/order；按名称索引、显式访问状态或迭代遍历检测循环及闭包，避免长链递归溢出/重复指数展开。allowIncomplete 只允许缺凭据，不放宽引用边界。
- [x] **Step 6: 运行** `node --test backup-rclone-dependencies.test.mjs backup-model.test.mjs backup-rclone.test.mjs`；预期全通过，原四类解析未回退。
- [x] **Step 7: 提交上述文件**：`feat(rclone): model composite remote dependencies`。

### Task 2: 原子配置管理与完整运行快照

**Files:** 修改 `backup-rclone.mjs`、`backup-rclone.test.mjs`、`backup-errors.mjs`。

**Interfaces:**
- 消费 Task 1 的图和闭包接口；`read().sections` 仍是完整注册表。
- `list()`/`read().remotes[]` 保留字段并增加 Task 1 的 dependencies/dependents/missing/cycle 和传播后的 ready；秘密仅出现在私有 sections，public fields 仍按 schema.secret 过滤。
- `preview(config)` 在原响应中增加 `existingRemotes: Array<{name,type,dependencies,ready}>`；来源 remotes 增加同样的脱敏依赖信息，sourceToken 等调用契约不变。
- `importConfig({config,names,replace,expectedRevision})` 仍只导入 names；在当前注册表上覆盖选中条目后校验最终图；缺凭据可保存，非法引用/循环/未知字段不可提交。返回值保持原契约。
- `selected(name)` 保持返回结构，其中 config/remotes 使用完整 ready 闭包；`runtimePath(target)` 始终返回该 target.config 闭包的内容寻址私有冻结文件，不能返回可变全局配置。
- `withBrowseSnapshot(name, expectedRevision, operation)` 的回调增加 `browsePolicy:{requireNonemptyEvidence:boolean}`；根为组合且闭包有 s3 时 true，其他 false。原 configPath/revision/type 与取消/清理语义保持。
- `deleteRemote(name, revision)` 发现直接 dependents 抛 `rclone_in_use`（409）；其余依赖错误为 400，缺失依赖为 409，revision 继续 `rclone_changed`（409）。错误消息不包含字段正文。

- [x] **Step 1: 写失败测试。** `imports only explicit selected dependencies` 使用已有 leaf 与来源同名不同 endpoint，选择 alias 而不选择 leaf 时断言旧 endpoint 保留；无现有 leaf 且未勾 leaf 时失败且文件字节不变。循环替换、缺失依赖、未知字段、未确认同名替换、stale revision 均无部分保存。
- [x] **Step 2: 写快照/秘密失败测试。** `freezes complete shared closures` 断言 selected、browse、runtime 包含 alias→crypt→union→两个 sftp，剔除无关 secret；materialize 两个 known_hosts。运行文件生成后编辑注册表，原文件内容不变；同内容路径相同；清理浏览临时文件；依赖未 ready 时不执行。`preserves crypt secrets without disclosure` 覆盖导入 obscure 不二次编码、编辑空值保留、stdin obscure 新密码、必填清除失败、preview/list/error 不含秘密。
- [x] **Step 3: 运行** `node --test backup-rclone.test.mjs`，确认新增测试失败。
- [x] **Step 4: 实现图元数据和最终集合校验。** 所有 mutation 在原 queue/revision 边界内读取、合并、校验再一次原子写入；编辑不能制造缺失/环；已有不完整凭据不应阻止修复不相关节点。删除按反向引用保护。
- [x] **Step 5: 实现完整快照。** 统一用闭包选取；遍历所有节点 materialize known_hosts；内容寻址基于完整、确定性配置；保留安全文件检查、私有权限、取消、revision 复查和 finally 清理。
- [x] **Step 6: 运行** `node --test backup-rclone.test.mjs backup-rclone-sources.test.mjs backup-engine.test.mjs`；预期全通过，来源 token/obscure/文件保护原测试仍通过。
- [x] **Step 7: 提交上述文件**：`feat(rclone): validate imports and freeze dependency snapshots`。

### Task 3: 数据身份与逐底层凭据刷新

**Files:** 新增 `backup-rclone-identity.mjs`；修改 `backup-model.mjs`、`backup-model.test.mjs`。

**Interfaces:**
- identity 模块导出 `rcloneDataIdentity(config:string, remote:string): unknown`，仅 model 使用；primitive 返回与旧 location 相同的对象，组合返回包含根、完整拓扑/有序映射、各节点数据位置与 crypt 加密参数的稳定结构。crypt password/password2 使用服务端 SHA-256 指纹，不对前端导出。
- 导出 `refreshRcloneCredentials(historicalSections:Map, currentSections:Map): Map`：只按同名 primitive 的旧连接身份比较刷新 `access_key_id/secret_access_key/session_token/pass/bearer_token/known_hosts`；不刷新 crypt 的 password/password2，不改变历史任何引用与其他段。
- `targetIdentity(target)` 外部契约不变，primitive 字符串与原实现逐字相同；组合纳入完整数据身份。`sameRcloneConnection(a,b)` 保留二参签名，比较完整数据映射；不用于限制整个历史快照的逐叶凭据刷新。
- `rotateRcloneSecrets(historical,current,{sections}={})` 保持二参兼容，sections 可提供完整当前注册表；有 sections 时无需当前 root 仍存在；返回原 target 结构并保留全部段。
- `renameRcloneRemote(target, remote)` 保留契约；只重命名根段及指向该根的内部引用，保留其余闭包、映射和值；已有 primitive 迁移结果兼容。

- [x] **Step 1: 写失败测试。** `tracks transitive data identity` 对 endpoint/host/user、引用路径、union 顺序/flags、combine 映射、crypt password/password2/加密选项分别断言 identity 改变；普通 secret、known_hosts 和固定运行项改变不改变 identity。primitive 四类型 identity 与预先按旧算法写出的 literal golden 值相等。
- [x] **Step 2: 写历史刷新失败测试。** `refreshes historical leaves from full current registry` 构造旧 alias→crypt→SMB，当前 alias 已改指另一 leaf，原 SMB 同名且位置相同密码已变，断言历史 SMB 密码刷新、旧路径/crypt password/password2/全部段保留；位置不同、节点改名或消失时旧值保留；验证多叶只更新匹配叶与根重命名不丢段。
- [x] **Step 3: 运行** `node --test backup-model.test.mjs`，确认新断言失败。
- [x] **Step 4: 实现身份接口。** 基础连接沿用旧过滤规则；组合字段保留有序映射，配置段/字段格式不影响身份；crypt 指纹只保留服务端内存身份比较，不增加持久化字段。
- [x] **Step 5: 实现逐叶刷新及 model 委托。** 从历史每个 primitive 独立匹配完整当前注册表，不因顶层 topology 变化跳过整份历史；重命名使用结构解析而非对字符串全局替换。
- [x] **Step 6: 运行** `node --test backup-model.test.mjs backup-store.test.mjs`；预期可执行项目通过，平台 skip 单独记录。
- [x] **Step 7: 提交上述文件**：`feat(rclone): preserve composite identities and historical credentials`。

### Task 4: 工作流、存储与间接目标影响

**Files:** 修改 `backup-store.mjs`、`backup-workflow.mjs`、`backup-store.test.mjs`、`backup-workflow.test.mjs`、`backup-errors.mjs`。

**Interfaces:**
- `store.syncRcloneTargets(configs:Map<string,string>, {sections}={})`：configs 为每个 ready 根的完整 config；sections 为当前完整私有注册表（含当前 Target 未用的叶）；兼容旧单参测试。数据库 schema version 仍为 2。
- `workflow.syncRclone()` 将 Task 2/3 输出传入 store，在已有文件/SQLite 同步与互斥边界中工作，不新增持久化图。
- `rcloneRemotes()` 继续同一 revision 返回列表，每项 targets 增加 `{id,name,taskCount,via:string,direct:boolean}`；via 是 Target 选择的根，direct 表示该根即当前节点。同一 Target 在节点下只出现一次。
- create/update Target 请求与响应结构不新增字段，内部 config/remotes 使用完整闭包。删除 Remote 继续检查直接 Target 与其他 Remote；间接影响通过列表元数据展示。

- [x] **Step 1: 写失败测试。** `syncs transitive changes without duplicate generations` 创建 Target/任务后修改叶 endpoint，断言只产生一个新代次、旧闭包保留；重复 init/sync 和模拟“配置文件已写，store 尚未同步”重启后代次不重复；primitive 升级零额外代次。迁移旧独立配置与恢复绑定仍通过。
- [x] **Step 2: 写工作流失败测试。** `refreshes retired historical root leaves` 当前根改指 B 后刷新仍存在的 A 密码，历史 A 可更新而 crypt 旧值不变；当前不再有旧根时也处理历史匹配叶。`reports indirect target impact and blocks deletion` 对共享叶断言多个 via、直接/间接标记、taskCount 去重正确，直接和反向引用删除拒绝，不删历史快照；API JSON 不含秘密。
- [x] **Step 3: 运行** `node --test backup-store.test.mjs backup-workflow.test.mjs backup-bind-restore.test.mjs`；Linux SQLite 路径必须有红测试证据，macOS 条件跳过不作为通过。
- [x] **Step 4: 实现闭包同步与历史刷新。** configs 更新当前目标并按身份选择代次；每个历史快照再独立接受完整 registry 的匹配普通凭据；保持现有事务、revision 和幂等同步。
- [x] **Step 5: 实现目标关联与保护。** 使用 Task 1 的可达关系推导 direct/via，不在前端重算私有配置；保持操作忙碌、认证、CSRF、来源 token 与路径授权行为。
- [x] **Step 6: 运行上述测试和** `node --test backup-lifecycle.test.mjs backup-service.test.mjs`；预期适用测试通过，schema/FK 无变化。
- [x] **Step 7: 提交上述文件**：`feat(rclone): synchronize composite targets and historical closures`。

### Task 5: 组合路径浏览与 S3 空目录保护

**Files:** 修改 `backup-rclone-browser.mjs`、`backup-rclone-browser.test.mjs`、`backup-workflow.mjs`、`backup-workflow.test.mjs`、必要时 `backup-engine.mjs`、`backup-errors.mjs`。

**Interfaces:**
- `createRcloneBrowser().list({remote,path,type,configPath,signal,browsePolicy})` 消费 Task 2 的内部策略；engine/workflow 原样传递，公共 Target/目录请求不新增字段。
- 组合含 s3 且目录结果为空时，执行一次固定参数、非递归全条目读取以取得存在证据；仍为空则报 `remote_directory_unverifiable`，让原目录选择器显示错误并允许手填。原 direct s3 判断保留；无 s3 的组合沿用 stat/IsDir 检查。

- [x] **Step 1: 写失败测试。** `browses logical composite paths` 断言 alias/crypt/union/combine CLI 仍访问根名与逻辑 path，combine 根只显示映射目录，不把路径展开到叶。`does not validate empty wrapped s3 prefix` 覆盖空目录+空证据报 unverifiable、有文件证据可用、非 s3 stat IsDir/缺失、direct s3 原行为不变。
- [x] **Step 2: 运行** `node --test backup-rclone-browser.test.mjs backup-workflow.test.mjs`，确认新增失败。
- [x] **Step 3: 实现策略传递与受限验证。** 不实现自定义 crypt 路径变换；额外 CLI 延续固定 args、同配置快照、30 秒/2 MiB/abort 限制；新错误中文为“无法确认此目录是否存在，请检查路径或手动填写。”
- [x] **Step 4: 运行上述测试。** 同时检查取消、配置 revision 改变、输出超限、超时和私有配置清理的原测试全通过。
- [x] **Step 5: 提交上述文件**：`fix(rclone): verify composite directory browsing safely`。

### Task 6: 四种模板、依赖勾选与原位编辑

**Files:** 修改 `src/backup-rclone-templates.mjs`、`src/backup-rclone-import.jsx`、`src/backup-rclone-remote-form.jsx`、`src/backup-rclone-form.mjs`、`backup-rclone-templates.test.mjs`、`backup-rclone-form.test.mjs`、`scripts/check-rclone-ui.mjs`；新增 `src/backup-rclone-import-selection.mjs`、`backup-rclone-import-selection.test.mjs`。

**Interfaces:**
- `rcloneTemplates` 和 `appendRcloneTemplate(config,type)` 原签名/返回结构不变，新增 crypt/alias/union/combine 模板，引用使用明确可替换的 `base_remote:` 占位，不含真实凭据；现有追加、唯一命名与选中名称行为不变。
- `resolveImportSelection(preview, requestedNames:string[]): {names:string[],requiredBy:Record<string,string[]>,missing:string[]}`：只使用脱敏 dependencies/existingRemotes；所选来源覆盖当前同名节点；未选择来源同名节点时使用当前依赖。当前不存在的必要来源依赖加入 names 并标注 requiredBy；没有可用来源的名字进入 missing，最终 names 正是 API 发送集合。
- 导入 checkbox 对被已选上层必需的依赖禁用取消，显示原因与真实计数；解除上层选择后可取消其依赖；missing 非空时不能确认；同名替换继续独立确认。
- `RcloneRemoteForm` 新建类型只用 manualRemoteTypes；编辑固定当前类型，组合字段按 schema 分组。已保存 secret 的空输入不触发 required，显式清除必填项且无替换仍禁止保存。

- [x] **Step 1: 写纯逻辑失败测试。** 新模板每种追加两次保持唯一名；resolveImportSelection 对多层共享/已有依赖复用/明确选择同名替换/必需依赖计数/解除上层/缺来源/来源循环都确定且不无限循环；不包含原始秘密。
- [x] **Step 2: 运行** `node --test backup-rclone-templates.test.mjs backup-rclone-import-selection.test.mjs backup-rclone-form.test.mjs`，确认新增行为失败。
- [x] **Step 3: 实现模板和选择 helper。** 复用 Task 1/2 的元数据，不另写引用正则；保留五 Tab 的草稿、个人/NAS token、上传异步竞争保护和局域网发现接线。
- [x] **Step 4: 实现原表单兼容与浏览器断言。** 扩展 `scripts/check-rclone-ui.mjs`：新建默认 SMB且下拉精确四项；导入五 Tab默认个人；粘贴四组合模板→预览→必要勾选→确认；编辑 crypt 空白保留/新密码/清除/失败重试；原自动命名、独立草稿、文件上传和窄屏断言保持。
- [x] **Step 5: 运行纯逻辑测试和** `node scripts/check-browser.mjs`、`node scripts/check-browser.mjs --https`；预期原表单与新增组合编辑/导入均通过，页面无额外“手动填写”入口。
- [x] **Step 6: 提交上述文件**：`feat(rclone): add composite templates to existing import flow`。

### Task 7: Remote 依赖图与引用详情

**Files:** 新增 `src/backup-rclone-graph.jsx`、`src/backup-rclone-graph-layout.mjs`、`backup-rclone-graph.test.mjs`、`scripts/check-rclone-composition-ui.mjs`；修改 `src/backup-rclone.jsx`、`src/backup-app.jsx`、`src/backup-app.css`、`scripts/check-browser.mjs`。

**Interfaces:**
- `layoutRemoteGraph(remotes): {nodes:Array<{name,x,y}>,edges:Array<{from,to}>,width:number,height:number}`，仅使用列表脱敏数据；固定层级/名称排序使重绘稳定，共享节点只绘制一次，异常环/缺失不使布局崩溃。
- `RcloneDependencyGraph({remotes,revision,selectedName,onSelect,onEdit,onClose})` 使用 SVG/modal；内部 search、relatedOnly、zoom、pan 不持久化；选择不存在时清空详情，仍存在时保留。onEdit 回到已有 remote-edit 侧栏。
- 图仅增加现有工具栏的“Remote 依赖图”；详情展示直接 dependencies、dependents、targets 的 direct/via；原编辑影响确认与删除面板消费同一元数据。

- [x] **Step 1: 写布局失败测试。** 四组合、多层共享、孤立节点、空列表、环/缺失状态、同集合不同输入顺序得到确定坐标与正确 caller→dependency 边；搜索/仅关系过滤不生成私有字段。
- [x] **Step 2: 运行** `node --test backup-rclone-graph.test.mjs`，确认缺少实现。
- [x] **Step 3: 实现布局和图模态。** SVG 箭头、分层卡片、配置状态、节点详情；复用已有 FocusRegion/关闭焦点恢复；节点键盘可选，按钮有名称；搜索、仅所选关系、缩放与 fit 明确可操作，窄屏详情可滚动。
- [x] **Step 4: 接入真实 App 与浏览器回归。** `scripts/check-rclone-composition-ui.mjs` 导出 `checkRcloneCompositionUi({page,workflow,root})` 并由 check-browser 调用；通过真实 API 准备临时配置，断言箭头方向、共享/孤立节点、选择/搜索/缩放/fit/键盘/关闭焦点、revision 刷新/删除选择、320px 无页面横向溢出、直接/间接影响确认及删除阻止。网络响应和 DOM 不含 crypt 密码或底层秘密。
- [x] **Step 5: 运行布局测试及** `node scripts/check-browser.mjs`、`node scripts/check-browser.mjs --https`、`node scripts/check-ui-parity.mjs`、`node scripts/check-ui-parity.mjs --https`；预期通过，Target/目录选择原入口未变。
- [x] **Step 6: 提交上述文件**：`feat(rclone): visualize remote dependencies and target impact`。

### Task 8: 真实组合恢复、打包与交付记录

**Files:** 修改 `scripts/check-real-rclone.mjs`、`scripts/check-real-directory-browser.mjs`、`docker/check-protocols.mjs`、`.github/workflows/check.yml`、`.github/workflows/docker.yml`、`backup-packaging.test.mjs`、`README.md`、`docs/superpowers/specs/2026-12-13-persistent-rclone-design.md`；新增 `docs/validation/2027-01-01-rclone-composition.md`。

**Interfaces:** 复用现有真实 runtime/服务器与临时状态夹具，保持 `DB_CLI`、`DB_MODULE_ROOT` 参数，CI 同时验证源码和实际 FPK payload；新共享服务端文件必须进入 Docker/fnOS 打包清单（按现有打包机制检查，禁止遗漏模块）。

- [x] **Step 1: 扩展真实夹具并先运行失败场景。** 四种组合分别执行 full→points→restore→文件摘要一致，combine Target 选择映射子目录；至少 alias→crypt→union→共享 SFTP，多 upstream 带合法空格/Unicode/flags。捕获配置断言完整冻结闭包、全部 SFTP 主机密钥；更新原“正常操作必须使用全局可变 configPath”的旧断言以检查私有冻结文件内容与权限。
- [x] **Step 2: 增加真实历史用例。** 改底层位置与 crypt 密码/盐后分别创建新代次，服务重启后旧代次仍可 points/restore且摘要一致；普通凭据刷新后旧映射可用。真实目录浏览覆盖四组合、combine 子目录、包装 S3 不存在前缀/空证据错误，不将 mock 结果写成真实验证。
- [x] **Step 3: 运行真实检查。** Linux/container 执行 `DB_CLI=<locked-worker> node scripts/check-real-rclone.mjs`、`node scripts/check-real-directory-browser.mjs` 和现有 Docker protocol 检查；所用 worker/rclone 来自既有 hash-locked 构建。若本机缺 Docker/Linux，先检查已有可用隔离环境；无法运行时明确记录缺口，不访问生产 NAS 补测。
- [x] **Step 4: 核对并接入 CI/打包。** 既有两 workflow 的相应真实/浏览器步骤包含新用例；打包测试断言新模块可导入；对实际 FPK payload 重跑组合和浏览器检查。保持运行版本、锁文件和数据库 E&R 不变。
- [x] **Step 5: 执行最终检查。** `npm test`、`npm run build`、`python3 -m unittest discover -s tests -v`、现有目录选择/局域网发现浏览器检查、CI 的适用真实协议检查；只因新失败或代码改变重跑相关检查。记录 Node 版本、通过/跳过数、命令和未执行原因。
- [x] **Step 6: 更新文档与自查。** README 写明八类支持、组合从原导入模板进入、依赖删除保护和历史行为；旧持久 rclone 设计标注本次取代的禁用范围，不改数据库 ER 图。验证记录包含入口截图、图截图、真实恢复摘要和实际限制；检查 diff 无 Demo mock/秘密/迁移/未授权部署。
- [x] **Step 7: 提交上述文件**：`test(rclone): verify composite backup and historical restore`。
- [ ] **Step 8: 交付审查。** 按所选执行技能完成整分支独立审查、修复实质问题并重跑相关验证；交付分支、变更摘要、证据和仍未执行的检查。未经用户指示不合并或部署。

## 准备与自审记录

- 基线：main `3db51fb`；离线 `npm ci --ignore-scripts --offline --no-audit --no-fund` 完成。macOS Node 22.23.3 `npm test`：249 项，196 通过、53 条件跳过、0 失败；跳过不计作真实 Linux/SQLite/协议验证。
- 已逐节核对 spec：配置/依赖 Task 1–2，身份/历史 Task 3–4，浏览 Task 5，既有入口 Task 6，图 Task 7，真实恢复/兼容/文档 Task 8；无数据库改动任务。
- 接口自查：私有 sections 仅服务端，前端仅消费 metadata；preview 与 selection 共用 dependencies 字段；runtime 与 browse 共用闭包；store 接收完整 registry 以覆盖历史根不再关联的叶。
- 执行方式建议 Native：八个任务共享依赖、身份和快照接口，由同一实现者连续完成后做一次独立整分支审查，可减少接口上下文反复交接。

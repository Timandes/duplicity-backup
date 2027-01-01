# Source、Processor、Target 实体与抽象接口

状态：用户已确认实体模型及基于现有 UI 的原型，并明确授权直接实施破坏兼容的重构。以全新数据格式为唯一实现，不提供旧版本兼容、迁移或升级路径。

## 目的与已确定的选择

将当前任务的目录来源、Duplicity 处理和备份目标整理为方案 A：Task 通过 `ext.sources[]` 绑定有序来源，并引用一个 Processor 和一个 Target，继续复用当前调度、受理队列、并发、超时、停止、进程监管及运行记录。新增“导出配置”，产物为包含凭据、历史代次、加密口令的独立加密配置包，支持手动下载和定时保存到已有位置；新安装可直接导入配置包。

用户已明确：Processor 独立保存并供多个 Task 引用；类型专属字段统一命名为 `ext`；ProcessorChain 的节点与顺序存入 `Processor.ext.nodes[]`，删除先前提出的 ProcessorStep 实体。Task 的有序来源与 mountPath 同样存入 `Task.ext.sources[]`，删除 TaskSource 实体。Source、Target 均保留自己的职责，Processor 不持久引用 Source 或 Target。

本图的“新增”表示新增逻辑实体，不要求每个实体都创建一张数据库表；列出的类型是目标模型，类型列举不等于所有扩展后端均在本次实现。Source/Processor 配置实体化及任务执行重构属于该模型；rclone crypt/chunker 等组合后端的实际支持仍属于后续扩展。

## 方案取舍

- 采用 A：Task 保存来源和目标引用，Processor 保存可复用处理配方。同一压缩/加密配方可用于下载和远端文件目标。
- 未采用 B：Processor 同时保存输入、步骤和目标，Task 只触发整条流程。其完整流程复用成立，但更换输入或目标需要另一份 Processor，而且原子处理器还要与流程节点另作区分。
- 链节点采用内嵌 `ext.nodes[]`，未采用独立 ProcessorStep。节点没有独立生命周期，数组可原子替换并直接表达顺序；代价是引用、删除依赖、无环和版本冲突由应用层维护。
- 来源绑定采用内嵌 `Task.ext.sources[]`，未采用独立 TaskSource。绑定只属于单个任务，不需要独立身份；数组位置表示输入顺序，sourceId 和 mountPath 表达引用及产物路径。JSON 内引用的完整性由应用层保证。

## 完整逻辑 E&R 图

`NEW` 为本次新增，`EXT` 为已有实体扩展，`EXISTING` 为已有逻辑配置。虚线关系表示 JSON 内引用，并非数据库外键。

```mermaid
erDiagram
    SOURCE_NEW }|..o{ TASK_EXT : "ext.sources 有序引用"
    PROCESSOR_NEW ||--o{ TASK_EXT : "被任务引用"
    TARGET_EXT ||--o{ TASK_EXT : "被任务引用"
    PROCESSOR_NEW }o..o{ PROCESSOR_NEW : "ext.nodes 有序引用"
    TASK_EXT ||--o{ GENERATION_EXT : "拥有配置代次"
    TASK_EXT ||--o{ RUN_EXT : "产生执行"
    GENERATION_EXT ||--o{ RUN_EXT : "执行引用代次"
    RCLONE_REMOTE_EXISTING o|..o{ TARGET_EXT : "rclone 位置引用"

    SOURCE_NEW {
        string id PK
        string name
        string type
        int revision
        json ext
    }
    PROCESSOR_NEW {
        string id PK
        string name
        string type
        int revision
        json ext
    }
    TARGET_EXT {
        string id PK
        string name
        string type
        int revision
        json ext
    }
    TASK_EXT {
        string id PK
        string name
        string type
        int revision
        string processorId FK
        string targetId FK
        json schedule
        json execution
        json retention
        json ext
    }
    GENERATION_EXT {
        string id PK
        string taskId FK
        json sourcesSnapshot
        json processorSnapshot
        json targetSnapshot
        string createdAt
    }
    RUN_EXT {
        string id PK
        string taskId FK
        string generationId FK
        string state
        string trigger
        json executionSnapshot
        json result
    }
    RCLONE_REMOTE_EXISTING {
        string name PK
        string type
        json ext
    }
```

ProcessorChain 是 `Processor.type = "chain"`，没有单独的链实体或节点实体。处理器自引用实际是一张可复用的有向无环图；每条链的直接子节点按数组顺序串行执行。

Task 的 `ext.sources[]` 内每项是来源绑定值对象，不是独立实体。数组位置是唯一输入顺序，不存 taskId、position 或独立绑定 ID。同一 Source 可以多次绑定，必须有明确、不冲突的产物路径；顺序用于确定性组装和日志，不等于要求所有 Source 串行读取。本图共有 7 个逻辑实体。

RcloneRemote 已存在于应用管理的 `rclone.conf` 中，图示是逻辑配置记录，不是要求新建 Remote 表。`ext` 是应用的规范化视图；由适配器与 rclone 原生配置格式转换。其多层依赖若后续开放，仍归位置适配侧，由 Target 引用最外层 Remote。

## 配置实体的抽象定义

以下 TypeScript 仅表达契约，不是需要立即编译的产品代码。ID、引用、校验等由应用服务解析；秘密使用私有存储的句柄表示，不要求新增 Secret 实体或秘密表。句柄在接口/API 中不暴露秘密值；导出快照时在受控环境内携带实际恢复所需秘密。

```ts
type Id = string;
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Ext<P = Record<string, Json>> = Readonly<{ schemaVersion: 1 } & P>;

interface Entity<K extends string, E> {
  readonly id: Id;
  readonly name: string;
  readonly type: K;
  readonly revision: number;
  readonly ext: E;
}

type SourceType = "directory" | "file" | "self-config" | "duplicity-point";
type ProcessorType =
  | "nop" | "archive" | "compression" | "encryption" | "chain"
  | "duplicity" | "configuration-validation";
type TargetType = "file" | "directory" | "duplicity" | "download" | "application-config";
type TaskType = "backup" | "restore" | "export-config" | "import-config";

type CredentialHandle = string;

// 值对象，不新增 Location 实体。不同协议是位置配置，不是新 Source 类型。
type StorageLocation =
  | { kind: "local"; shareId: Id; path: string }
  | { kind: "native"; url: string; credentials: CredentialHandle }
  | { kind: "rclone"; remote: string; path: string };

type SourceDefinition =
  | Entity<"directory", Ext<{ shareId: Id; path: string }>>
  | Entity<"file", Ext<{ input: FileInput }>>
  | Entity<"self-config", Ext<{ scope: "complete-takeover" }>>
  | Entity<"duplicity-point", Ext<{
      sourceTaskId: Id; generationId: Id; point: string;
    }>>;

type FileInput =
  | { kind: "shared-file"; shareId: Id; path: string }
  | { kind: "upload"; uploadId: Id };

interface ChainNode {
  readonly nodeId: string;       // 链内唯一的节点实例 ID
  readonly processorId: Id;     // 允许重复引用同一个 Processor
}

type ProcessorDefinition =
  | Entity<"nop", Ext<{}>>
  | Entity<"archive", Ext<{ format: string; direction: "pack" | "unpack" }>>
  | Entity<"compression", Ext<{
      algorithm: string; direction: "compress" | "decompress"; level?: number;
    }>>
  | Entity<"encryption", Ext<{
      format: string; direction: "encrypt" | "decrypt"; credential: CredentialHandle;
    }>>
  | Entity<"chain", Ext<{ nodes: readonly ChainNode[] }>>
  | Entity<"duplicity", Ext<{
      mode: "full-only" | "full-and-incremental";
      fullIfOlderThan: string; compression: boolean; volumeSizeMiB: number;
      encryption: { enabled: false } | { enabled: true; credential: CredentialHandle };
    }>>
  | Entity<"configuration-validation", Ext<{ purpose: "import" }>>;

type TargetDefinition =
  | Entity<"file", Ext<{ location: StorageLocation }>>
  | Entity<"directory", Ext<{ shareId: Id; path: string; mode: "create-new" }>>
  | Entity<"duplicity", Ext<{ location: StorageLocation }>>
  | Entity<"download", Ext<{ fileName: string }>>
  | Entity<"application-config", Ext<{ mode: "replace"; scheduling: "paused" }>>;

// Task.ext 的嵌套值对象，不是实体。
interface SourceBinding {
  readonly sourceId: Id;
  readonly mountPath: string;
}

type TaskExt = Ext<{ sources: readonly SourceBinding[] }>;

interface TaskDefinition extends Entity<TaskType, TaskExt> {
  readonly processorId: Id;
  readonly targetId: Id;
  readonly schedule: Schedule | null;
  readonly execution: ExecutionPolicy;
  readonly retention: RetentionPolicy;
}

interface Generation {
  readonly id: Id;
  readonly taskId: Id;
  readonly sourcesSnapshot: readonly FrozenSourceBinding[];
  readonly processorSnapshot: FrozenProcessor;
  readonly targetSnapshot: FrozenTarget;
  readonly createdAt: string;
}

interface Run {
  readonly id: Id;
  readonly taskId: Id;
  readonly generationId: Id;
  readonly state: RunState;
  readonly trigger: "manual" | "schedule";
  readonly executionSnapshot: FrozenExecution;
  readonly result?: RunResult;
}

interface RcloneRemote {
  readonly name: string;
  readonly type: string;
  readonly ext: Ext; // 后端专属字段的规范化视图；秘密用受控句柄表示
}
```

`Schedule`、`ExecutionPolicy` 沿用现有调度与执行概念；`RetentionPolicy` 复用当前保留全部、完整链数量和年龄语义，为独立文件目标另提供按完整产物数量清理，禁止把文件数量套用成 Duplicity 恢复点数量。下载、配置应用等无版本目标不提供自动清理能力。

`FrozenSourceBinding`、`FrozenProcessor`、`FrozenTarget` 是其配置、位置及恢复依赖的深快照，包含递归展开的链节点及每个节点当时的类型、版本、ext；只保存 ID 或 revision 不足以支持重装恢复。历史凭据按新模型的连接身份与轮换规则保留；冻结内容配方不等于冻结失效的访问密码。`FrozenExecution` 固定当次计划/执行身份、执行策略和使用的配置身份；运行状态沿用现有队列/执行状态机。

上传源、下载目标和内置配置导入流程允许以内置/临时定义参与执行，不要求先写入常驻的 Source、Processor、Target 目录。ER 图描述常驻模型；临时执行仍必须有可追踪的执行身份和配置快照。

### ProcessorChain 示例

```json
{
  "id": "export-config",
  "name": "配置包打包、压缩与加密",
  "type": "chain",
  "revision": 1,
  "ext": {
    "schemaVersion": 1,
    "nodes": [
      { "nodeId": "pack", "processorId": "archive-config" },
      { "nodeId": "compress", "processorId": "gzip-default" },
      { "nodeId": "encrypt", "processorId": "encrypt-config" }
    ]
  }
}
```

链数组顺序是唯一执行顺序，不再保存额外的 position。ext 不是无约束的任意属性袋：按 type 和 schemaVersion 校验结构，拒绝不支持的算法/参数，不根据配置或导入包加载任意代码。通用属性 id/name/type/revision 与类型专属 ext 分开。`Task.ext.sources[]` 表达输入绑定顺序，`Processor.ext.nodes[]` 表达处理步骤顺序，二者独立。

保存链时校验节点引用存在、nodeId 唯一、无环、输入输出可衔接；删除 Processor 时检查所有 Task 和 chain 引用。上述检查与写入必须协调为一个一致操作，避免 JSON 引用缺少外键造成悬空引用。并发更新继续使用 revision 检查。组合的深度、节点数和资源限制由实施阶段制定。

### Task.ext 来源绑定示例

以下为 Task 的来源与流程引用片段，计划、执行和保留字段省略：

```json
{
  "id": "nightly-files",
  "name": "文件定时备份",
  "type": "backup",
  "revision": 1,
  "processorId": "duplicity-full",
  "targetId": "s3-repository",
  "ext": {
    "schemaVersion": 1,
    "sources": [
      { "sourceId": "file-a", "mountPath": "documents/a.pdf" },
      { "sourceId": "file-b", "mountPath": "settings/b.json" }
    ]
  }
}
```

保存任务时校验 sources 非空、sourceId 存在、相对路径合法及可判定的路径冲突；目录展开后才能发现的冲突由当次组装继续检查，禁止静默覆盖。单一目录来源允许 `mountPath: ""`，明确表示将其内容放在产物根；不能把这个约定推广为允许任意绝对路径或路径穿越。删除 Source 前检查所有 Task.ext.sources 引用，不能仅依赖数据库外键。来源绑定变更以 Task.revision 原子更新，按既有内容身份规则影响下一代次；Generation.sourcesSnapshot 保留有序绑定和每个来源的完整定义，而非仅保存 ID。Run 使用受理时冻结的绑定，后续 Task.ext 修改不改变已受理执行。

## 运行接口的抽象定义

持久配置不保存打开的流、句柄、明文环境变量或执行对象。运行对象由本次冻结配置创建。

```ts
type DataKind = "files" | "blob" | "validated-config" | "repository-plan";
declare const handleBrand: unique symbol;
interface DataHandle { readonly [handleBrand]: true }
interface Data { readonly kind: DataKind; readonly handle: DataHandle }

interface RunContext {
  readonly runId: Id;
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
  readonly workspace: string;
  defer(cleanup: () => Promise<void>): void;
  report(event: RunEvent): void;
}

interface Source {
  readonly definition: SourceDefinition;
  validate(ctx: RunContext): Promise<void>;
  read(ctx: RunContext): Promise<Data>;
}

interface Processor {
  readonly definition: ProcessorDefinition;
  readonly accepts: readonly DataKind[];
  readonly produces: readonly DataKind[];
  validate(): Promise<void>;
  process(input: Data, ctx: RunContext): Promise<Data>;
}

interface Target {
  readonly definition: TargetDefinition;
  readonly accepts: readonly DataKind[];
  validate(ctx: RunContext): Promise<void>;
  write(data: Data, ctx: RunContext): Promise<WriteReceipt>;
}

interface WriteReceipt {
  readonly kind: "file" | "directory" | "download" | "restore-point" | "configuration";
  readonly artifactId: string;
  readonly location?: string;
  readonly completedAt: string;
}

interface VersionedTarget extends Target {
  listVersions(ctx: RunContext): Promise<Version[]>;
  readVersion(id: string, ctx: RunContext): Promise<Data>;
  previewRetention(policy: RetentionPolicy, ctx: RunContext): Promise<RetentionPreview>;
  applyRetention(preview: RetentionPreview, ctx: RunContext): Promise<void>;
}

interface Task {
  readonly definition: TaskDefinition;
  validate(): Promise<void>;
  submit(request: RunRequest): Promise<RunRef>;
  stop(runId: Id): Promise<void>;
  getRun(runId: Id): Promise<Run>;
}

interface TaskRunner {
  execute(runId: Id): Promise<void>; // 内部消费已受理 Run，不绕过队列直接调用
}
```

辅助类型 RunEvent、RunRequest、RunRef、RunResult、Version、RetentionPreview 在实施规格中细化；本稿约束其语义而不规定最终 API 字段。RunRequest 只包含明确支持的当次覆盖，如手动强制全量和 expectedRevision，不允许用请求任意替换既有任务的来源/目标或注入引擎参数。RetentionPreview 应携带绑定代次、策略、目标版本和待删集合的可复核凭证，实际清理前重新核验；不能把它理解为无需复核即可重复执行的删除列表。

### 方法语义与资源所有权

- Source.validate/read：校验当次访问权限并取得输入。DirectorySource/FileSource 输出带逻辑路径的文件集合；单个上传包可输出 blob。SelfConfigSource 在受控一致性边界内生成完整配置快照，而不是直接复制正在变化的数据库及附属文件；不把 /data 开放为普通来源。
- Processor.validate/process：校验类型专属定义并执行处理。NOP 原样返回输入；Archive 负责 files/blob 转换；压缩和加密对 blob 执行正向或反向处理；配置校验处理器输出 validated-config。ProcessorChain 顺序传递输出，节点事件带 nodeId；失败后不再启动后续节点。
- TaskRunner 的输入组装：按 Task.ext.sources 的顺序及各项 mountPath 把多个来源组合为 files，默认路径冲突失败；一个未装入文件树的 blob 可以原样交给 blob 处理器。多个源不自动获得跨源同一时刻快照一致性。
- DuplicityProcessor.process：产出绑定输入快照和 Duplicity 选项的 repository-plan，配套 DuplicityTarget.write 用一次真实引擎操作执行该计划。处理器本身不持久引用目标；计划不混同于已成功写入的回执，不能被 NOP 或普通 FileTarget 当作可下载文件。能力检查包含语义匹配，不仅比较 DataKind。
- Target.validate/write：核验写入目的及能力；文件目标发布完整文件；DirectoryTarget 接受 files 并按现有权限/安全规则发布到授权共享内尚不存在的新目录，拒绝覆盖；下载目标发布后端生成的可下载产物而非依赖长 HTTP 连接；配置目标仅接受已验证配置；Duplicity 目标写入仓库。write 返回已确认结果；它不承诺所有存储后端都有可回滚事务，结果不确定必须单独报告。
- Source/Processor/Target 向 ctx.defer 注册本次资源，TaskRunner 在成功、失败、停止、超时后清理；共享传入句柄由运行上下文管理，链节点不能提前释放后续还需要的输入。DataHandle 指向运行内的流、私有文件树或计划，不进入配置快照，不要求将全部数据读入内存。
- VersionedTarget 为可选能力，不强迫下载/配置应用目标实现恢复点和清理。读取配置包的临时 Source 可适配目标的读取能力；无需为所有源类型增加版本管理方法。
- Task.submit 先冻结可执行配置并持久受理，返回 RunRef；手动和定时共用该入口。TaskRunner 在获得执行槽及资源锁后执行，stop 发起终止，必须等实际工作停止再释放执行槽。保留现有重启不补跑、不重试语义。

运行顺序：受理并冻结配置 → 排队 → 锁与执行槽 → read/组装 → process → write → 核验结果 → 在版本目标上执行适用的保留策略 → 记录最终结果 → 清理。本次定义不重新实现现有受理队列与进程监管。

## 新模型历史代次与配置导入

- 本稿补充的建模决定：目录恢复统一定义为 DuplicitySource → NOPProcessor → DirectoryTarget；DirectoryTarget 是 Target 的子类型，不新增顶层实体。DuplicityProcessor 显式区分 full-only 与 full-and-incremental，前者每次全量，后者应用全量周期。
- 配置代次固定输出身份。处理器或嵌套子处理器的有效内容配置变化在下一次受理前建立对应的新代次；只改名称/计划等元数据继续沿用既有规则。运行中使用其已受理快照。
- 读取历史时使用保存的来源/处理/目标定义，不依赖已删除或已修改的当前实体。配置包必须携带这些定义及所需秘密；恢复处理器配方只能调用本应用已注册支持的实现。
- 导出包本身加密由 Processor 完成，不以 Target 的 rclone crypt 包装代替。恢复口令以及首次取回远端文件需要的访问方式在应用之外保管，避免恢复依赖只存在于尚不能取得/解密的包内。
- 配置导入是内置的一次性维护流程：上传 blob → 解密 → 解压 → 解包 → 校验 → ApplicationConfigTarget。应用配置时需要暂停调度并协调全部活动执行，不允许普通 Run 把正在使用的数据库直接覆盖。切换和结果记录需要独立维护上下文，不依赖将被替换的旧运行记录仍然可写；失败保留可恢复的原状态。导入后计划暂停，经挂载和连接检查后由用户启用。
- 具体包格式、加密封装、数据库一致性快照机制、维护切换与回滚机制、传输适配、资源限制及验收矩阵留给后续完整实施规格与计划；本稿不宣称这些机制已实现。

### 配置包与普通归档 v1

配置包使用固定格式。前缀依次为 ASCII `DBPK`、单字节版本 `01`、4 字节大端无符号 JSON 头长度。头部最多 4096 字节，仅含 `content: "configuration"`、`compression: "none" | "gzip"`、`salt` 与 `nonce`。后两项为每包重新生成的 16 字节盐与 12 字节随机数，采用含标准填充的 Base64。头部之后依次为 AES-256-GCM 密文及 16 字节认证标签。完整前缀与原始头字节一起作为 AAD。口令为 1 至 4096 字节有效 UTF-8，固定采用 scrypt（N=32768、r=8、p=1、maxmem=64 MiB）派生 32 字节密钥。

认证成功后按头部声明解压，解析 `{"version":1,"configuration":<私有快照>}` 并执行当前存储格式的离线校验。导入只使用内置解码流程。头部和归档均使用 UTF-8 紧凑 JSON，解析后按原有属性顺序经 `JSON.stringify` 重新编码须逐字节一致。明文归档与解压输出最多 64 MiB，gzip 数据最多 65 MiB，完整输入最多 65 MiB 加 4121 字节。重复键、未知字段、不支持的版本、截断和多余字节均拒绝。

普通文件归档采用 `{"version":1,"entries":[...]}`，父目录在子项之前。目录项含 `type: "directory"` 和相对 `path`，文件项含 `type: "file"`、相对 `path` 和标准 Base64 `data`。包含编码开销的归档上限为 64 MiB、65536 项、128 层。普通文件加密封装的 `content` 为 `"files"`，配置导入拒绝该类封装。Duplicity 直接使用暂存目录，普通归档的内存限制不适用于它。

## 破坏兼容的实施边界

用户明确说明当前没有用户，授权直接调整模型，不考虑兼容、迁移和升级。此前迁移评估已撤销，不进入实施要求。

- 数据库只支持新格式；删除 schema 1→2 升级、旧任务字段读取、遗留 rclone 目标迁移、双写及旧 API 适配。
- Source、Processor、Target 统一以 id/name/type/revision/ext 持久化；Task 来源只保存在 ext.sources[]，ProcessorChain 节点只保存在 ext.nodes[]。
- 删除旧 Task.shareId/source/options/config 业务字段和 Target.kind/url/credentials/config 等旧实体字段；存储协议仍作为 ext.location.kind 的值对象，不是旧实体兼容层。
- 清理旧的客户端类型、表单、测试夹具、示例及构建/打包引用。测试和文档只表达新模型，不提供旧请求自动转换。
- 检测到非本格式的持久数据时明确拒绝打开，不执行自动迁移、静默重置或删除。重构授权不等于操作远端部署或清空 NAS 数据；本轮只在隔离工作区与合成数据中实施。
- 保留新模型自身的历史代次、备份链保留、凭据保护、恢复到新目录、进程监管和故障恢复。配置导入使用新格式的导出包，导入过程的失败回滚属于功能正确性，不属于旧版本升级兼容。
- 本次采用当前项目 React UI、Node.js ESM、SQLite 和现有 Duplicity/rclone 引擎；保留当前主干已完成的连接测试、局域网发现和目录浏览能力。

## 实施与验证

下一步按实施计划完成新模型、完整配置导出/导入、文件/目录与远端目标适配、现有 UI 集成，以及 Linux 真实引擎与容器验收。原型仍是示例数据，不作为已完成实现。

# Source、Processor、Target 实体与抽象接口

当前实现使用 SQLite schema 3 和 DBPK v1。本文描述逻辑模型、持久化与执行边界。真实 Linux 引擎与制品验证的范围见文末记录。

## 目的与已确定的选择

Task 通过 `ext.sources[]` 绑定有序来源，并引用一个 Processor 和一个 Target，继续复用当前调度、受理队列、并发、超时、停止、进程监管及运行记录。“导出配置”生成包含凭据、历史代次、加密口令的独立加密配置包，支持手动下载和定时保存到已有位置；新安装可直接导入配置包。

用户已明确：Processor 独立保存并供多个 Task 引用；类型专属字段统一命名为 `ext`；ProcessorChain 的节点与顺序存入 `Processor.ext.nodes[]`，删除先前提出的 ProcessorStep 实体。Task 的有序来源与 mountPath 同样存入 `Task.ext.sources[]`，删除 TaskSource 实体。Source、Target 均保留自己的职责，Processor 不持久引用 Source 或 Target。

本图的“新增”表示新增逻辑实体，不要求每个实体都创建一张数据库表；列出的类型是目标模型，类型列举不等于所有扩展后端均在本次实现。Source/Processor 配置实体化及任务执行重构属于该模型。合并主干时保留了 crypt、alias、union、combine 的实际支持；chunker 留待后续扩展。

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

RcloneRemote 已存在于应用管理的 `rclone.conf` 中，图示是逻辑配置记录，不是要求新建 Remote 表。`ext` 是应用的规范化视图；由适配器与 rclone 原生配置格式转换。多层依赖归位置适配侧，由 Target 引用最外层 Remote；组合配置、完整依赖闭包和依赖图沿用主干能力。

## 配置实体的抽象定义

以下 TypeScript 表达逻辑契约。服务端私有 ext 与代次快照保存恢复所需的实际凭据值，口令可为明文。没有独立 Secret 表，SQLite 本身不加密。私有目录为 0700，数据库与配置文件为 0600，rclone obscure 可以还原。配置包另用 AES-256-GCM 认证加密。API 仅在写入时接收秘密，公开定义使用相应的 credentialConfigured 标志。输入口令与位置凭据均不回显。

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
type TaskType = "backup" | "restore" | "export-config";

type Credential = string;

// 值对象，不新增 Location 实体。不同协议是位置配置，不是新 Source 类型。
type StorageLocation =
  | { kind: "local"; shareId: Id; path: string }
  | { kind: "native"; url: string; credentials: Record<string, Credential> }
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
  | Entity<"archive", Ext<{ format: "json"; direction: "pack" | "unpack" }>>
  | Entity<"compression", Ext<{
      algorithm: "gzip"; direction: "compress" | "decompress"; level?: number;
    }>>
  | Entity<"encryption", Ext<{
      format: "aes-256-gcm"; direction: "encrypt" | "decrypt"; credential: Credential;
    }>>
  | Entity<"chain", Ext<{ nodes: readonly ChainNode[] }>>
  | Entity<"duplicity", Ext<{
      mode: "full-only" | "full-and-incremental";
      fullIfOlderThan: string; compression: boolean; volumeSizeMiB: number;
      encryption: { enabled: false } | { enabled: true; credential: Credential };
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
  readonly ext: Ext; // 后端专属字段的规范化视图，公开投影已脱敏
}
```

`Schedule`、`ExecutionPolicy` 沿用现有调度与执行概念；`RetentionPolicy` 复用当前保留全部、完整链数量和年龄语义，为独立文件目标另提供按完整产物数量清理，禁止把文件数量套用成 Duplicity 恢复点数量。下载、配置应用等无版本目标不提供自动清理能力。

`FrozenSourceBinding`、`FrozenProcessor`、`FrozenTarget` 是其配置、位置及恢复依赖的深快照，包含递归展开的链节点及每个节点当时的类型、版本、ext；只保存 ID 或 revision 不足以支持重装恢复。历史凭据按新模型的连接身份与轮换规则保留；冻结内容配方不等于冻结失效的访问密码。`FrozenExecution` 固定当次计划/执行身份、执行策略和使用的配置身份；运行状态沿用现有队列/执行状态机。

浏览器下载目标和导出任务持久保存。上传仅用于临时输入，不能作为常驻来源。配置导入由独立维护操作执行，使用内置解码与应用配置目标，不接受普通任务提交。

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

保存链时校验节点引用存在、nodeId 唯一、无环、输入输出可衔接；删除 Processor 时检查所有 Task 和 chain 引用。上述检查与写入必须协调为一个一致操作，避免 JSON 引用缺少外键造成悬空引用。并发更新继续使用 revision 检查。处理链展开时含根节点在内最多 64 个节点，嵌套最多 12 层。每个任务最多 256 个来源绑定。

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

Data.handle 是不可枚举的运行期句柄，不充当持久凭据引用。持久配置不保存打开的流、运行期句柄、环境变量或执行对象。运行对象由本次冻结配置创建。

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

受理请求返回后台运行记录。完成回执包含 kind、completed、artifactId 和 completedAt，下载回执另带 downloadToken 和 expiresAt。RunRequest 只包含明确支持的当次覆盖，如手动强制全量和 expectedRevision，不允许用请求任意替换既有任务的来源/目标或注入引擎参数。RetentionPreview 应携带绑定代次、策略、目标版本和待删集合的可复核凭证，实际清理前重新核验；不能把它理解为无需复核即可重复执行的删除列表。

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

### 来源、计划和自动清理边界

- `self-config` 和 `duplicity-point` 必须单独使用且 `mountPath` 为空字符串。保存任务、校验快照和运行时读取均拒绝其他挂载路径。
- 浏览器下载有效期 15 分钟。当前目标为 `download` 时禁止启用计划。创建、编辑任务或目标、保存计划和导入快照共用此校验。导入先校验再暂停计划。历史代次只检查其当时的输入、配方与目标能力，不套用当前计划或当前保留策略。
- 计划触发时重新读取当前 Remote。手动受理失败直接拒绝。定时执行核实当前任务、启用状态、计划版本和触发标识后，在原受理锁内记录失败的 Run，包含安全错误码、触发时刻、triggerKey 和计划版本。相同计划版本同一触发不重复入队。Remote 缺失或仍为草稿时不会退回旧凭据，也不会立即重试。重叠跳过和取消规则保持有效。
- 自动清理前，独立文件的 `receipt.artifactId` 必须出现在通过完整性校验的预览版本中，且不在待删集合内。时间回拨或同毫秒排序使该条件不成立时，保留写入成功结果并报告 `retention_uncertain`，不执行删除。Duplicity 继续要求先确认新增恢复点，并在清理预览中再次见到已确认的点。

## 新模型历史代次与配置导入

- 本稿补充的建模决定：目录恢复统一定义为 DuplicityPointSource → NOPProcessor → DirectoryTarget；DirectoryTarget 是 Target 的子类型，不新增顶层实体。DuplicityProcessor 显式区分 full-only 与 full-and-incremental，前者每次全量，后者应用全量周期。
- 配置代次固定输出身份。处理器或嵌套子处理器的有效内容配置变化在下一次受理前建立对应的新代次；只改名称/计划等元数据继续沿用既有规则。运行中使用其已受理快照。
- 编辑原生 S3 同一地址时，界面留空的凭据字段在请求中省略并沿用原值。明确清除令牌时向 `ext.location.credentials.sessionToken` 写入 `null`。服务只在匹配的 S3 更新中消费此命令，当前定义和同一目标同一地址的历史代次删除该字段。其他端点不变，公开定义仍只返回配置标志。私有快照不存清除命令。
- 读取历史时使用保存的来源/处理/目标定义，不依赖已删除或已修改的当前实体。配置包必须携带这些定义及所需秘密；恢复处理器配方只能调用本应用已注册支持的实现。
- 导出包本身加密由 Processor 完成，不以 Target 的 rclone crypt 包装代替。恢复口令以及首次取回远端文件需要的访问方式在应用之外保管，避免恢复依赖只存在于尚不能取得/解密的包内。
- 配置导入是内置的一次性维护流程：上传 blob → 解密 → 解压 → 解包 → 校验 → ApplicationConfigTarget。应用配置时需要暂停调度并协调全部活动执行，不允许普通 Run 把正在使用的数据库直接覆盖。切换和结果记录需要独立维护上下文，不依赖将被替换的旧运行记录仍然可写；失败保留可恢复的原状态。导入后计划暂停，经挂载和连接检查后由用户启用。
- 一次导出在同一配置互斥区读取规范化 Remote 定义，同步 SQLite 就绪缓存并提取私有快照。快照 schemaVersion 为 3，必填字段包括 sources、processors、targets、tasks、generations、settings、remoteConfigs 与 rcloneDefinitions。实体 ext.schemaVersion 固定为 1。快照不含运行记录、用户文件、缓存、临时下载、锁或进程。
- `rcloneDefinitions` 是导出时应用管理的实时目录，包含尚未就绪的草稿。每项 `{id,config}` 保存 Remote 名称与单段规范 INI，校验时将所有段组合后检查依赖图。`remoteConfigs` 是 SQLite 中的就绪缓存，每项及代次快照保存根 Remote 的完整依赖闭包，供代次冻结及历史恢复使用。导入依据前者重建实体文件，不用旧缓存复活已经消失的 Remote。执行时从冻结闭包物化独立文件和全部 SSH 主机密钥，不把可能变化的主配置文件传给引擎。只有 workflow 可以提供权威实时目录，store 的内部快照默认目录为空；历史缓存不能反推已消失或变化的实时配置。
- 上传与预览各有 5 分钟有效期，按 UID 校验。应用前重新核对配置摘要与目录身份。维护期间暂停调度并等待活动进程、直接操作和清理结束。服务在同一父目录构建新状态，持久化包含新旧目录身份的日志，再依次重命名、激活并提交。持久提交前中断按日志回滚，提交后中断继续清理。目录身份异常时停止切换。导入的计划一律禁用并移除执行 UID。

### 配置包与普通归档 v1

配置包使用固定格式。前缀依次为 ASCII `DBPK`、单字节版本 `01`、4 字节大端无符号 JSON 头长度。头部最多 4096 字节，仅含 `content: "configuration"`、`compression: "none" | "gzip"`、`salt` 与 `nonce`。后两项为每包重新生成的 16 字节盐与 12 字节随机数，采用含标准填充的 Base64。头部之后依次为 AES-256-GCM 密文及 16 字节认证标签。完整前缀与原始头字节一起作为 AAD。口令为 1 至 4096 字节有效 UTF-8，固定采用 scrypt（N=32768、r=8、p=1、maxmem=64 MiB）派生 32 字节密钥。

认证成功后按头部声明解压，解析 `{"version":1,"configuration":<私有快照>}` 并执行当前存储格式的离线校验。导入只使用内置解码流程。头部和归档均使用 UTF-8 紧凑 JSON，解析后按原有属性顺序经 `JSON.stringify` 重新编码须逐字节一致。明文归档与解压输出最多 64 MiB，gzip 数据最多 65 MiB，完整输入最多 65 MiB 加 4121 字节。重复键、未知字段、不支持的版本、截断和多余字节均拒绝。

普通文件归档采用 `{"version":1,"entries":[...]}`，父目录在子项之前。目录项含 `type: "directory"` 和相对 `path`，文件项含 `type: "file"`、相对 `path` 和标准 Base64 `data`。包含编码开销的归档上限为 64 MiB、65536 项、128 层。普通文件加密封装的 `content` 为 `"files"`，配置导入拒绝该类封装。Duplicity 直接使用暂存目录，普通归档的内存限制不适用于它。

## 实施边界与验证

SQLite 只接受当前格式。服务检测到不支持的数据库、实体结构、计划或配置包时直接拒绝。日志及 PID 文件要求应用账号持有、单链接和 0600 权限。fnOS 安装准备只初始化已验证的空私有根目录，不递归改写已有内容。

React 界面保留任务表、概览和运行记录页签、侧栏、草稿保护与调度控制。来源、处理器、目标独立管理。四步任务向导依次选择来源、处理器、目标并确认。恢复点页确认后创建恢复任务。设置中的手动导出提交可见的 export-config 任务，运行记录提供 15 分钟内按 UID 检查的下载。定时导出选用独立文件目标。目标区保留 Remote 编辑、导入、连接测试、局域网发现及目录浏览。

API 以 `/app/duplicity-backup/api/` 为前缀。来源、处理器、目标和任务分别使用 `sources`、`processors`、`targets` 和 `tasks`。修改和删除校验 expectedRevision。任务执行由 `POST tasks/:id/execute` 受理，定时配置单独使用 `PUT tasks/:id/schedule`。下载通过 `POST download` 提交令牌。导入依次调用 `POST config/import/upload`（二进制）、`preview`（uploadId、password）、`apply`（token），再用 `GET config/import/status` 按 operationId 核对结果。响应丢失可用原用户、原配置实例和同一 token 重试。状态保存在进程内，重启后需重新读取实际配置。

[验证记录](../../validation/2027-01-01-source-processor-target.md) 列出实际运行命令、环境和待验项。原型与测试夹具不随制品发布。

### 配置实例与 HTTP 请求

服务每次打开运行实例（含新启动、成功替换和失败后的回滚重开）都为该实例分配新 UUID。非维护期间的 `GET status` 将其作为 `configurationInstance` 返回。该标识仅用于并发校验，不参与授权，也不写入数据库或可移植快照。

- HTTP 非 GET 请求必须携带唯一的 `X-DB-Instance: <configurationInstance>`，同时保留管理员、同源、CSRF 和实体版本检查。缺少、重复或不匹配的实例条件返回 `409 configuration_instance_changed`。普通 GET 可携带相同条件。`GET status` 和 `GET config/import/status` 可独立读取。维护期间普通操作暂停。
- 客户端用一个实例条件请求整个目录、共享、设置和对应的任务详情。条件冲突时丢弃本批数据并整体重读。所有草稿、确认、向导的分步请求和回退操作沿用原数据的实例。状态轮询不能改写该条件。配置切换后关闭旧确认，保留并禁用脏草稿。用户须明确放弃并重新打开，即使实体 ID、revision 与 generationId 完全相同。
- 网关通过 `workflow.forInstance(id)` 建立请求专用接口。读完请求体后，服务在分派调用时核对当前实例。调度器与服务内直接调用属于可信入口，不传 HTTP 头。进入配置互斥区后再次检查实例生命周期，关闭时终止旧队列并等待旧操作退出，旧调用不会转移到新实例。已受理的 apply 仅用原 UID、原实例和同一 token 返回已有操作，不重复执行。

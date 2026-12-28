# Pi Workbench（Electron Desktop App）架构设计

> 范围：Phase 1（M0 协议与环境验证 → M1 MVP 闭环）。首发验证平台：macOS arm64。本文将 `gpt-6.3-astra` 架构评审修正落实为模块职责、数据契约和验收用例。

## 1. 项目定位与架构决策

Pi Workbench 将用户本机 `~/.pi/agent/sessions/` 下已有的 40+ 项目文件夹与历史 `pi` 会话接入桌面工作台：左栏查找和打开会话，中栏在原生 `pi` 中继续工作，右栏观察异步子代理。现有项目、会话文件和插件配置无需迁移。

**兼容性目标是 100% 兼容现有 `pi` 插件生态。** `pi-atelier`、`pi-subagents`、`pi-undo-tree`、`pi-checklist`、`pi-autoresearch`、`pi-extension-manager` 均重度依赖原生 TUI API。采用 **Electron 外围工作台 + 中央内嵌真 `pi` TUI**：主进程通过 `node-pty` 启动用户已安装的 `pi`，Renderer 通过 `@xterm/xterm` 呈现其终端输出。否决纯 RPC 重写对话界面：RPC 不能替代这些插件依赖的 widget、弹层、快捷键与原生终端交互。Workbench 不重写 TUI、不替换插件、不修改用户的全局 `settings.json`。

| 数据或状态 | 权威来源 | Workbench 的职责 |
| --- | --- | --- |
| 历史会话及其内容 | Pi JSONL 文件 | 建可重建的浏览索引；从左栏请求原生 `pi` 打开 |
| 已打开 Tab 对应的会话及回合状态 | 该 PTY 中的 Pi Bridge | 维护动态绑定和状态灯，不从终端输出或文件更新时间推断 |
| 异步子代理运行状态 | `pi-subagents` 的 `status.json` | 按确切 `sessionId` 归属并只读展示；所有控制留在 TUI |

## 2. 技术栈、进程与安全基线

| 层 | 技术与职责 |
| --- | --- |
| 工程 | `electron-vite` + TypeScript；分别构建 Main、Preload、Renderer 及索引 Worker 入口 |
| Renderer | React + TailwindCSS + Zustand + `react-resizable-panels`；只维护 UI 状态和来自 Main 的数据投影 |
| 终端 | Main 使用 `node-pty`；Renderer 使用 `@xterm/xterm`、`@xterm/addon-webgl`、`@xterm/addon-fit`、`@xterm/addon-web-links` |
| 索引 | 独立 Worker 或 `utilityProcess` 持有 `better-sqlite3` 连接并开启 WAL；扫描、JSONL 解析、迁移和查询均在索引进程侧执行，严禁阻塞 Electron 主线程 |
| 文件监听 | `chokidar` v4 不支持 glob；监听目录，在回调中筛选路径，定期做全量枚举对账（reconciliation）以补漏 |

```text
Renderer ── typed IPC / Preload ── Main ── node-pty ── 用户本机 pi + 现有插件
                                    │                       │
                                    │     Bridge 状态文件 ←──┘
                                    ├── 异步消息 ── Index Worker / utilityProcess ── SQLite WAL
                                    └── 只读 Subagents Observer ── status.json / log tail
```

### 2.1 IPC 与文件边界

- `BrowserWindow` 显式启用 `contextIsolation: true`、`nodeIntegration: false`。Preload 通过 `contextBridge` 暴露具名方法和可退订订阅，不暴露原始 `ipcRenderer`、任意文件读取、任意命令执行或完整 `process.env`。Main 校验调用窗口、参数类型及大小、`ptyId` 所属关系；页面不允许任意导航或弹新窗。终端链接经 Main 校验后只交给系统打开 `http` / `https`。
- `sessions.list({ filter, cursor })` 返回会话元数据；`pty.openSession({ sessionKey })`、`pty.openNew({ projectKey })` 由 Main 解析索引中已识别的文件或工作目录，复查后启动，Renderer 不传任意 `cwd`、命令、参数或文件路径。`pty.write`、`pty.resize`、`pty.close` 只作用于已有的 `ptyId`；终端输出、退出、绑定状态通过具名事件发送。`subagents.list()` / 状态变更订阅传只读 DTO；`subagents.tail({ runKey, stepIndex })` 只返回受限的文本尾部。
- `pty.pickAndOpenNew()` 不接收参数。Main 用绑定到当前窗口的系统弹窗选目录，复用工作目录校验后启动 Pi；取消返回 `null`。
- 会话、桥接状态和子代理文件读取共用路径边界校验。以已登记的根目录 `realpath` 为锚点，用路径组件判断包含关系（不能只检查字符串前缀）；禁用 watcher 的符号链接跟随，拒绝根下指向外部或未经校验的符号链接。打开文件时尽量使用 `O_NOFOLLOW`，以文件描述符确认是预期根下的常规文件；路径或文件身份在校验与打开间发生变化时拒绝读取。macOS 临时目录以解析后的根为准。`status.json` 中的绝对路径、`parentSession` 字段、日志文件名不得变成任意读取入口。日志作为纯文本显示，不执行其中的 HTML 或终端控制序列。
- 原生 `pi` 及其插件仍以当前用户身份运行，沿用 Pi 自己的项目资源信任行为；Electron 的隔离用于约束桌面页面及 IPC，不把 PTY 里的既有插件改造成沙箱。诊断日志不记录完整环境、终端输出、会话正文或子代理日志内容。

## 3. 核心模块

### 3.1 登录 Shell 环境 — `src/main/env.ts`

Electron 从 Finder 启动时未必拿到终端中的 `PATH` 和插件环境。Main 启动时创建一个共享 Promise，异步调用 `/bin/zsh -ilc`，脚本只输出本次调用生成的起始哨兵、`/usr/bin/env -0` 和结束哨兵。哨兵使用随机标识和 NUL 边界；按 `Buffer` 截取哨兵之间的内容并按 NUL 分割，每项仅在第一个 `=` 处分开键值，保留值中的换行、空格及 `=`。忽略 shell 启动脚本输出的横幅和 stderr，不把它们当环境变量。

超时为 **3 秒**；超时则终止采集，执行失败、哨兵缺失或格式无效则回退到 Main 的 `process.env` 快照。成功或回退结果在本次 App 生命周期只缓存一次。以缓存的 `PATH` 定位本机 `pi`；找不到时提示检查 Pi 安装和登录 Shell 环境，保留左栏浏览能力。每次 spawn 复制环境并加入 `TERM=xterm-256color` 和该 PTY 的桥接变量；不把环境整体传给 Preload/Renderer。观测器只接收所需的 `PI_SUBAGENTS_TEMP_ROOT` 配置。

### 3.2 PTY 进程池与动态会话绑定 — `src/main/pty/manager.ts`

**进程身份与会话身份分离。** 每 Tab 一个独立 PTY，池中记录由主进程生成的 `ptyId`（主键）、进程及进程组信息、绑定、最后接受的 `seq` 和生命周期。打开历史会话时在 header 指定的 `cwd` 中以参数数组执行 `pi -e <bridge.ts> --session <absolute-session-file>`；新建会话在选中项目的 `cwd` 中执行 `pi -e <bridge.ts>`，不带 `--continue`。缺失或不可用的 `cwd` 不默默回退到其它目录。JSONL 文件由原生 Pi 创建或更新，Workbench 不触碰其内容。

#### Bridge 注入与上报协议 — `resources/pi-bridge-extension.ts`

- 开发和打包环境都解析出桥接文件的真实绝对路径；打包时放在 ASAR 外可读的资源目录。每次仅用 `-e` 注入，不改 `settings.json`，也不关闭 Pi 的默认插件发现。
- Phase 1 采用信号文件：Main 在仅当前用户可访问的私有临时目录（`0700`）为 PTY 分配路径，spawn 时设置 `PI_WORKBENCH_PTY_ID` 与 `PI_WORKBENCH_SIGNAL_FILE`。扩展在同目录写临时文件（`0600`）并原子 `rename` 更新快照；串行发布，`seq` 在同一 PTY 内跨扩展重绑保持递增。Main 监听父目录，按已分配路径读取，并用启动后补读和对账补足合并或遗漏的事件。快照描述完整的当前状态，允许跳过中间版本。协议可由本地 Unix Socket 承载，但 Phase 1 只实现信号文件。

```ts
interface PiBridgeSnapshotV1 {
  version: 1
  ptyId: string
  seq: number
  event: 'session_start' | 'session_switch' | 'before_agent_start' |
         'agent_start' | 'agent_end' | 'agent_settled'
  sessionId: string | null
  sessionFile: string | null
  cwd: string
  turnStatus: 'idle' | 'running' | 'failed'
}
```

通过 `ctx.sessionManager` 和当前上下文读取 `sessionId`、`sessionFile` 与 `cwd`，不用进程启动时的 `cwd` 或命令行作为最终绑定。新会话的 `sessionFile` 可以在首次落盘前为 `null`，但可用的 `sessionId` 仍用于归属；文件路径仅作元数据，不能绕开索引和文件边界校验。Main 校验协议、路径与已知 `ptyId` 是否对应，只接受活 PTY 的递增 `seq`；旧快照和关闭后抵达的事件丢弃。

| 事件 | 状态及绑定规则 |
| --- | --- |
| `session_start` | 初次启动或重建时提交当前绑定；新会话初始化为 `idle` |
| `session_switch` | 成功切换时原子提交新绑定并替换旧绑定。目标 Pi 若提供原生 `session_switch`，直接监听；若当前安装版在 `/new`、`/resume`、`/fork` 后只发送带对应 `reason` 的新 `session_start`，桥接将其转换为协议的 `session_switch`。`session_before_switch` 不用于确认绑定，取消操作保持原状态 |
| `before_agent_start` / `agent_start` | 更新身份字段，置为 `running` |
| `agent_end` | 记录本次底层运行结果，保持 `running`：Pi 仍可能重试、压缩重试或处理排队的消息 |
| `agent_settled` | 最终稳定后，确认本轮最终错误才置 `failed`，成功或用户中止则置 `idle`。若安装版只提供 `aborted`，用本轮最后的有效 assistant 结果（如 `stopReason: 'error'`）判定错误；不能把上一次重试错误或历史消息误当最终错误 |

#### 打开、切换与关闭

1. **从左栏打开**：Main 在同一个序列化的检查/预留步骤里先查 `sessionId → ptyId`（以及可用的规范文件路径），已绑定直接返回现有 Tab；启动期间查 pending reservation，重复点击复用同一启动。Bridge 上报后用真实绑定替换 reservation；启动失败或退出释放占位。没有有效 Bridge 报告时显示状态不可用，不把猜测的绑定当成已确认状态。
2. **从 TUI 内切换**：以成功上报为准，原子更新 `ptyId → binding` 和反向索引，再通知左、右栏重算。左栏防双开不拦截原生 TUI 命令。若用户在两个 TUI 内手动切到同一会话，保留两条真实绑定并沿用已有归属 Tab 作为左栏聚焦和右栏归属目标；该 Tab 解除绑定后，从剩余精确匹配中选取（按打开顺序）。不自动关闭 Tab，也不按 `cwd` 合并。
3. **切 Tab**：`Terminal` 实例按 `ptyId` 创建一次；非活跃 Tab 用 CSS 隐藏，但继续接收输出且保留 scrollback。退出活跃状态时只卸载 WebGL addon，避免撞到 Chromium WebGL Context 上限；重新激活时等布局尺寸非零再 `fit`、同步 `pty.resize` 并聚焦。WebGL 初始化或 context 恢复失败时使用 xterm 默认渲染器。PTY 输出按每 Tab 顺序入队，避免启动输出早于订阅；限制 scrollback，输出积压时做背压，不静默截断终端控制流。
4. **关闭与退出**：主动关闭 Tab、确认关闭窗口或退出应用时进入幂等清理流程。确认这是 Workbench 创建的 PTY 进程组，先发送可退出信号并等待有限时间，未退出则对**整个进程组**升级为 `SIGKILL`；不能只杀 `pi` PID。释放订阅、终端实例、绑定、reservation 和私有信号文件。M0 验证 macOS 上的 PGID 隔离及普通子进程清理；不通过查杀临时目录里记录的 PID 来停止插件自行脱离该进程组的后台任务。后者仍由原生插件控制。

#### 渲染进程恢复（v0.3.0）

- 主进程的 `WorkbenchRuntime` 持有 PTY、Bridge、会话索引和子代理观察器。渲染进程消失时断开输出订阅，重载受信任的页面。窗口意外销毁时注销旧 IPC 并创建新窗口，复用同一个运行时。重连只查询已有标签，不重新启动 Pi。
- 每个 PTY 的无界面 xterm 按顺序处理输出和尺寸变化，保存当前画面和 2,000 行回滚记录。解析队列达到 256 Ki 个 UTF-16 码元时暂停读取，降至 128 Ki 时恢复。界面断连不阻塞解析。子进程在断连期间退出时，保留其画面和退出通知，释放会话绑定。
- 每个标签最多一个输出包等待确认。重新订阅时使旧序号失效，在解析批次之间序列化快照。界面先按原尺寸回放，期间禁用向 PTY 写入，再确认序号并接收增量。积压的增量超过 256 Ki 个码元时改用新快照。布局单独保存在内存，重连仍按主进程登记的根目录校验文件访问权限。
- 页面加载失败、15 秒内未订阅输出或渲染进程崩溃均计入 60 秒滑动窗口。依次立即重载、延迟 2 秒重载、禁用 WebGL 重载，第四次显示手动重试页。手动重试清空计数并保留兼容模式。主进程退出后内存快照失效。

### 3.3 会话索引器 — `src/main/sessions/`

- **扫描**：枚举 `~/.pi/agent/sessions/--<path>--/<timestamp>_<session-id>.jsonl`。首行必须是 Pi 会话 header，解析 `cwd`、`id`、`version`、`timestamp`、可选 `parentSession`。以 header 的 `cwd` 分组与判定目录是否存在，不把有损编码的目录名反解成真实路径。
- **元数据**：用最新有效 `session_info.name` 作为标题，否则使用首条用户消息的纯文本短摘要，再回退到无标题；用文件 `mtime` 作为最后更新时间，统计有效 `type: 'message'` 条目数（文件级，包含分支中的消息，不等同于当前 TUI 对话轮数）。流式读取并限制单行及摘要大小，无需在 DB 保留正文。无换行的尾部记录若尚不可解析，等待下一次变更或重试，保留已有有效索引；单个损坏文件不得中断扫描。
- **索引存储**：SQLite 文件放在 Electron `userData` 下；索引进程独占连接和写入。`sessions` 以规范文件路径为键，保存 `session_id`、`cwd`、`version`、`timestamp`、`parent_session`、`title`、`summary`、`message_count`、`cwd_exists`、`mtime`、`size`；为项目分组、更新时间排序及 ID 查找建普通索引。首页按工作目录汇总全部项目、最近会话修改时间与会话数量，不加载会话正文或明细。选择项目后，索引进程在对应目录内按标题、路径做参数化过滤并排序分页，使用会话路径区分并列项。游标与目录、过滤条件和会话排序偏好绑定。输入与查询结果应可关联，防止慢响应覆盖新过滤结果。
- **更新**：启动先复用已有缓存，再对根目录扫描。`chokidar` 监听目录变化，合并密集通知；按 `(mtime, size)` 跳过未变化文件，变化则重新提取该文件元数据并批量提交，删除确认后只移除索引记录。周期性 reconciliation（初始可设为 30 秒）补发现新目录、删除、漏报，并重新检查项目 `cwd`，即使 JSONL 没有变动。暂时不可读不视为已删除；缓存可重建。`cwd` 缺失的组标红并保留历史条目，左栏提示不可启动；Phase 1 不提供迁移。

### 3.4 `pi-subagents` 只读观测 — `src/main/subagents/`

1. **发现**：扫描 `os.tmpdir()` 下名称匹配 `pi-subagents-*` 的目录，从 `<root>/async-subagent-runs/<id>/status.json` 读取状态；同样纳入 `PI_SUBAGENTS_TEMP_ROOT` 指定的根（配置为相对路径时按 Pi 进程启动的 `cwd` 解析）。监听已发现的相关目录并定期 reconciliation（初始可设为 5 秒），发现新根和新 run、补偿 watcher 漏报。监听传目录路径，不把示例中的 `*` 传给 `chokidar`。
2. **更新**：按 `runKey`（规范根路径与 run 目录 ID 的组合）保存最后有效快照，归一化展示名称、状态和开始/结束时间。覆盖写、原子 rename 都触发重读，同一轮扫描合并事件。JSON 解析失败时保留最后有效快照并做有限退避重试（如 100 / 300 / 1000 ms）；首次未读到有效快照时不伪造任务，重试耗尽后等待下次变化或对账。对确认消失的目录只移除内存快照；**不主动删除或写入插件临时文件**。耗时以有效起止时间计算，运行中用当前时间更新，没有可信时间则展示 `—`。
3. **归属**：严格将 `status.json.sessionId` 与当前 `ptyId ↔ sessionId` 映射表精确匹配。当前 Tab 显示归属自己的任务；缺失 `sessionId` 或没有任何活绑定的任务归入“全局 / 未归属任务”。已匹配其它 Tab 的任务不进入全局分组。桥接绑定变化、Tab 关闭和新快照均重新计算，严禁按 `cwd`、项目目录或任务名推测归属。
4. **日志**：用户展开任务后才读 `output-<n>.log`。Main 仅接受已知 `runKey` 和合法的非负步骤索引，自己拼出文件名，按 §2.1 校验路径并从文件末尾定量读取（初始上限 64 KiB/次），返回文本和截断标记；替换、截短或尚未创建时安全地重读或提示暂无输出。不开启全量日志流。
5. **控制边界**：Phase 1 严格只读。右栏无 `steer` / `stop` 按钮或写入 IPC，不生成控制文件，也不向 TUI 注入控制命令。用户在真 `pi` TUI 的 `/subagents-fleet` 中执行控制，避免两个控制面争用插件状态。

## 4. 三栏 UI 与代码目录

| 区域 | Phase 1 行为 |
| --- | --- |
| 左栏 | 文件夹列表显示路径和最近会话时间，点击后进入项目内的历史会话列表，支持返回原位置、快速标题/路径过滤、孤儿目录标红、已绑定会话的 `idle` / `running` / `failed` 状态灯；点击已有绑定聚焦 Tab；在有效项目目录下新建会话。未绑定历史会话不显示活跃状态灯。 |
| 中栏 | 多 Tab 真 `pi` TUI。Tab 标题和状态来自绑定及索引；支持聚焦与关闭，切 Tab 使用 CSS 隐藏保活。键盘交互交给当前 TUI，插件弹层与输入仍由 Pi 处理。 |
| 右栏（可折叠） | 文件预览支持代码高亮、Markdown 预览与源码切换、长行软换行。高亮在独立 Worker 中进行，渲染器仅接收文本和样式类。实时展示“当前会话任务”和“全局 / 未归属任务”，含状态、耗时与按需日志尾部。折叠不停止后端观测；展开使用最新快照。 |

`react-resizable-panels` 管理三栏尺寸与折叠，Zustand 管理 `activePtyId`、Tab 列表、过滤条件和索引/观测 DTO。`Terminal` 及 addon 实例由中栏组件按 `ptyId` 持有，不放进 Zustand，也不因 Zustand 状态更新而重建。Main 持有实际 PTY、绑定和资源生命周期。

```text
resources/
  pi-bridge-extension.ts      # 由 pi -e 加载的轻量桥接扩展
src/
  main/
    index.ts                  # BrowserWindow、启动和退出协调
    env.ts                    # 登录 Shell 环境采集与缓存
    ipc.ts                    # 具名 IPC、调用方权限与参数校验
    fs-boundary.ts            # 受限根目录和安全文件读取
    pty/
      manager.ts              # 进程池、进程组、绑定与打开去重
      bridge.ts               # 订阅并验证信号快照
    sessions/
      client.ts               # Main 与索引进程的异步请求/事件
      worker.ts               # 扫描、监听、WAL 与查询入口
      parser.ts               # 流式提取 JSONL 元数据
      schema.ts               # SQLite schema 与迁移
    subagents/
      observer.ts             # 根发现、状态快照与重试对账
      tail.ts                 # 受限日志尾部读取
  preload/
    index.ts                  # contextBridge 白名单
  renderer/src/
    App.tsx                   # 三栏布局
    panels/                   # 会话栏、TUI Tabs、子代理面板
    terminal/                 # xterm 生命周期及 addons
    stores/                   # Zustand UI 状态与只读 DTO
  shared/
    protocol.ts               # DTO、桥接快照与 IPC 契约
```

## 5. 里程碑与验收

### Phase 1 — M0：协议与环境验证

- **构建与运行**：在 macOS arm64 上验证 `electron-vite` + `node-pty` + `better-sqlite3`，覆盖开发态及打包产物。两种 native addon 与目标 Electron ABI/arm64 对齐，构建时重建或选取匹配预编译件，按需从 ASAR 解包；验证 Worker 入口、WAL 开启及 packaged bridge 可读。以 Finder 启动实测 `PATH`、含换行和 `=` 的环境值，以及 3 秒超时回退；索引读写期间终端输入不被 DB 阻塞。
- **桥接与生命周期**：用原生 `/new`、`/resume`、`/fork` 验证同一 `ptyId` 的动态绑定及当前 Pi 的事件兼容。测试取消切换、正常完成、自动重试、最终失败和用户中止；`agent_end` 不误显示空闲。检查连续点击老会话只开一个 PTY，退出时验证该 PTY 进程组中的普通子进程一起退出。
- **真实子代理目录**：由现有 `pi-subagents` 启动真实异步 run，验证默认目录、自定义临时根、实际 `status.json` 字段及日志索引。测试覆盖写、rename、损坏 JSON、漏通知和日志截断；两个相同 `cwd`、不同 `sessionId` 的 Tab 不串任务，未匹配任务归全局。验证符号链接越界读取被拒绝。

### Phase 1 — M1：MVP 闭环

- 从本机 40+ 项目分组浏览历史、快速筛选、识别孤儿目录；打开一条历史会话、重复点击聚焦既有 Tab，并能在有效项目目录新建会话。新写入或删除由索引收敛到磁盘现状。
- 中栏同时运行多 Tab，在 Tab 间往返时保留输出和插件 UI，无销毁重建或花屏；同一窗口仅活跃 Tab 挂载 WebGL。对六个已列出的插件逐个做原生 TUI 交互 smoke test，覆盖它们使用的面板、快捷键或命令，验证启动桥接没有改变用户插件配置。
- 右栏随桥接动态重分组，显示真实状态、耗时及有字节上限的按需 log tail；通过 `/subagents-fleet` 控制 run 后面板能观察到状态变化。检查右栏没有第二套控制入口。

### Phase 2 — 明确延后

以下功能不进入 Phase 1 的 UI、接口或交付验收：

- 跨项目 FTS5 全文搜索（Phase 1 只有标题/路径快速过滤）。
- 孤儿目录一键 Fork 迁移（Phase 1 只标红、提示不可启动）。
- Git Diff 审查面板。
- JSONL 实时只读阅读器及 Tree 分支图。
- OSC 桌面通知。
- HMR 无损恢复（Phase 1 的终端保活只覆盖同一窗口内切 Tab）。

import type { ListOrder } from './sorting'

export type TurnStatus = 'idle' | 'running' | 'failed'

export interface PiBridgeSnapshotV1 {
  version: 1
  ptyId: string
  seq: number
  event: 'session_start' | 'session_switch' | 'before_agent_start' | 'agent_start' |
    'agent_end' | 'agent_settled'
  sessionId: string | null
  sessionFile: string | null
  cwd: string
  turnStatus: TurnStatus
}

export interface SessionMeta {
  sessionKey: string
  sessionId: string
  cwd: string
  cwdExists: boolean
  version: number
  timestamp: string
  title: string
  summary: string
  messageCount: number
  mtime: number
  size: number
}

export interface ProjectGroup {
  projectKey: string
  cwd: string
  cwdExists: boolean
  total: number
  latestMtime: number
}

export type HistoryRequest = { sessionKey: string; page: number; branch: string; query: string }
export type HistoryItem = {
  role: string; text: string; time: string; model: string; tokens: number
  details: { title: string; body: string }[]
}
export type HistoryPage = {
  items: HistoryItem[]; page: number; pages: number; total: number; skipped: number
  branches: { id: string; label: string }[]
}
export type WebAction = { action: 'back' | 'forward' | 'reload' | 'stop' | 'hide' | 'state' }
  | { action: 'go'; url: string }
  | { action: 'bounds'; x: number; y: number; width: number; height: number }
export type WebState = { url: string; back: boolean; forward: boolean; loading: boolean; error: string }
export type MachineSnapshot = {
  cpu: string; load: number; total: number; used: number
  disks: { mount: string; size: number; used: number }[]
  cards: { model: string; load?: number; used?: number; total?: number; temperature?: number }[]
  rx: number; tx: number; appMemory: number; appCPU: number
  processes: { pid: number; name: string; cpu?: number; memory?: number }[]
}
export type LocalTarget = { path: string; name: string; directory: boolean; line?: number; column?: number }

export interface PtyTabState {
  shell?: ShellPreset
  closeFailed?: boolean
  exitNotice?: string
  ptyId: string
  sessionKey: string | null
  sessionId: string | null
  cwd: string | null
  turnStatus: TurnStatus | null // No verified bridge report yet.
}

export interface SubagentRunDto {
  runKey: string
  sessionId: string | null
  ptyId: string | null
  cwd: string | null
  name: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'paused' | 'partial' | 'unknown'
  startedAt: number | null // Unix milliseconds.
  endedAt: number | null
  elapsedMs: number | null // At snapshot time; the UI can tick running tasks from startedAt.
  steps: { stepIndex: number; name: string }[]
}

export type SubagentLogTailResult =
  | { available: true; text: string; truncated: boolean }
  | { available: false }

export type FsEntry = { name: string; path: string; isDirectory: boolean; size: number }
export type FsListResult = { path: string; parentPath: string | null; entries: FsEntry[]; error?: string }
export type SystemShortcuts = { home: string; drives: string[]; shortcuts: { label: string; path: string }[] }
export type FsFileResult =
  | { status: 'ok'; name: string; path: string; content: string; truncated: boolean; size: number; ext: string }
  | { status: 'binary'; size: number }
  | { status: 'too_large'; size: number }
  | { status: 'error'; message: string }

export interface WorkbenchStatus {
  piAvailable: boolean
  bridgeAvailable: boolean
}

export type ProxyMode = 'inherit' | 'custom' | 'direct'
export type TerminalLaunchMode = 'direct' | 'shell'
export type ShellPreset = 'pwsh' | 'powershell' | 'git-bash' | 'cmd' | 'zsh' | 'bash' | 'custom'
export type WorkbenchSettings = {
  proxy: { mode: ProxyMode; url: string; noProxy: string }
  terminal: { mode: TerminalLaunchMode; shell: ShellPreset; customShellPath: string }
}
export type WorkbenchPlatform = 'darwin' | 'win32' | 'linux' | (string & {})
export type WorkbenchSettingsResponse = { settings: WorkbenchSettings; platform: WorkbenchPlatform }

type Subscribe<T> = (listener: (event: T) => void) => () => void

export interface SessionListRequest { projectKey?: string; filter: string; cursor?: string; order?: ListOrder }
export interface SessionListResult { projects?: ProjectGroup[]; sessions: SessionMeta[]; nextCursor: string | null }
export type SearchScope = 'all' | 'title' | 'body'
export type SearchTimeRange = 'all' | 'today' | '7d' | '30d'
export interface SessionSearchRequest {
  query: string
  scope: SearchScope
  projectKey?: string
  timeRange: SearchTimeRange
  limit?: number
}
export interface SessionSearchHit {
  session: SessionMeta
  matchField: 'title' | 'cwd' | 'user' | 'assistant'
  snippet: string
  highlights: [number, number][] // UTF-16 offsets into snippet; end is exclusive.
  isActiveBranch: boolean
  matchTimestamp: number | null // Unix milliseconds for message matches.
}
export interface SessionSearchResult { hits: SessionSearchHit[]; total: number; query: string }
export interface PtyOutput { ptyId: string; data: string; snapshot?: { cols: number; rows: number } }
export interface PtyExit { ptyId: string; exitCode: number; signal?: number }

export interface WorkbenchApi {
  browser(request: WebAction): Promise<WebState>
  machine(): Promise<MachineSnapshot>
  link(request: { ptyId: string; target: string }): Promise<LocalTarget>
  menu(request: { key: string }): Promise<string>
  recover(): Promise<{ layout: string; safe: boolean }>
  saveLayout(layout: string): void
  showDiagnostics(): Promise<void>
  getStatus(): Promise<WorkbenchStatus>
  settings: {
    get(): Promise<WorkbenchSettingsResponse>
    save(settings: WorkbenchSettings): Promise<WorkbenchSettingsResponse>
  }
  sessions: {
    history(request: HistoryRequest): Promise<HistoryPage>
    list(request: SessionListRequest): Promise<SessionListResult>
    search(request: SessionSearchRequest): Promise<SessionSearchResult>
    onChange: Subscribe<void>
  }
  pty: {
    list(): Promise<PtyTabState[]>
    openShell(request: { path: string; shell: ShellPreset }): Promise<PtyTabState>
    openSession(request: { sessionKey: string }): Promise<PtyTabState>
    openNew(request: { projectKey: string }): Promise<PtyTabState>
    pickAndOpenNew(): Promise<PtyTabState | null>
    write(request: { ptyId: string; data: string }): Promise<void>
    resize(request: { ptyId: string; cols: number; rows: number }): Promise<void>
    close(request: { ptyId: string }): Promise<boolean>
    // Return a Promise to defer delivery of the next batch (e.g. until xterm's write callback).
    onOutput: (listener: (event: PtyOutput) => void | Promise<void>) => () => void
    onExit: Subscribe<PtyExit>
    onState: Subscribe<PtyTabState>
  }
  subagents: {
    list(): Promise<SubagentRunDto[]>
    onChange: Subscribe<SubagentRunDto[]>
    tail(request: { runKey: string; stepIndex: number }): Promise<SubagentLogTailResult>
  }
  explorer: {
    getShortcuts(): Promise<SystemShortcuts>
    listPath(request: { path: string; showHidden?: boolean }): Promise<FsListResult>
    listProjectDir(request: { ptyId: string; relPath: string }): Promise<FsListResult>
    readFile(request: { path: string }): Promise<FsFileResult>
    openNewSessionAtPath(request: { path: string }): Promise<PtyTabState>
  }
  openExternal(request: { url: string }): Promise<void>
}

export const IPC = {
  browser: 'workbench:browser',
  machine: 'workbench:machine',
  link: 'workbench:link',
  menu: 'workbench:menu',
  history: 'workbench:history',
  openShell: 'workbench:open-shell',
  status: 'workbench:get-status',
  recover: 'workbench:recover',
  saveLayout: 'workbench:layout',
  showDiagnostics: 'workbench:show-diagnostics',
  settingsGet: 'workbench:settings-get',
  settingsSave: 'workbench:settings-save',
  sessionList: 'workbench:sessions:list',
  sessionSearch: 'workbench:sessions-search',
  sessionChange: 'workbench:sessions:changed',
  ptyList: 'workbench:pty:list',
  ptyOpenSession: 'workbench:pty:open-session',
  ptyOpenNew: 'workbench:pty:open-new',
  ptyPickAndOpenNew: 'workbench:pty-pick-and-open-new',
  ptyWrite: 'workbench:pty:write',
  ptyResize: 'workbench:pty:resize',
  ptyClose: 'workbench:pty:close',
  ptyOutput: 'workbench:pty:output',
  ptyOutputReady: 'workbench:pty:output-ready',
  ptyOutputAck: 'workbench:pty:output-ack',
  ptyExit: 'workbench:pty:exit',
  ptyState: 'workbench:pty:state',
  subagentList: 'workbench:subagents:list',
  subagentChange: 'workbench:subagents:changed',
  subagentTail: 'workbench:subagents:tail',
  explorerGetShortcuts: 'workbench:explorer:get-shortcuts',
  explorerListPath: 'workbench:explorer:list-path',
  explorerListProjectDir: 'workbench:explorer:list-project-dir',
  explorerReadFile: 'workbench:explorer:read-file',
  explorerOpenNewSessionAtPath: 'workbench:explorer:open-new-session-at-path',
  external: 'workbench:open-external',
} as const

import { isListOrder, type ListOrder } from '../../../shared/sorting'
import { remember, recall } from '../layout'
import { create } from 'zustand'
import type { ProjectGroup, PtyTabState, SessionMeta, SubagentRunDto, SystemShortcuts, WorkbenchApi, WorkbenchStatus } from '../../../shared/protocol'
import { connectPtyOutput, forgetPtyOutput } from '../terminal/output'

interface LaunchLabel { title: string; cwd: string }

export type WorkbenchTheme = 'dark' | 'watercolor-light'
export type FileTab = { path: string; name: string }
type LeftView = 'sessions' | 'explorer'
export type RightTab = 'files' | 'subagents'

const themeKey = 'pi-workbench.theme.v2'

const orderKey = 'pi-workbench.session-order'
function getStoredOrder(): ListOrder {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(orderKey) ?? 'null')
    if (isListOrder(stored)) return stored
  } catch { /* Use defaults if preferences are unavailable. */ }
  return { project: 'updated', session: 'updated' }
}

function getStoredTheme(): WorkbenchTheme {
  try { return localStorage.getItem(themeKey) === 'dark' ? 'dark' : 'watercolor-light' }
  catch { return 'watercolor-light' }
}

interface State {
  theme: WorkbenchTheme
  status: WorkbenchStatus | null
  projectKey: string | null
  projects: ProjectGroup[]
  selectProject(projectKey: string | null): void
  filter: string
  order: ListOrder
  setOrder(order: ListOrder): void
  searchOpen: boolean
  settingsOpen: boolean
  sessions: SessionMeta[]
  nextCursor: string | null
  loadingSessions: boolean
  tabs: PtyTabState[]
  activePtyId: string | null
  leftView: LeftView
  explorerShortcuts: SystemShortcuts | null
  explorerLoading: boolean
  explorerError: string | null
  fileTabs: FileTab[]
  activeFilePath: string | null
  filePreviewRequest: number
  focusRequest: number
  sessionOwners: ReadonlyMap<string, string>
  sessionTitles: ReadonlyMap<string, string>
  launchLabels: ReadonlyMap<string, LaunchLabel>
  subagents: SubagentRunDto[]
  rightTab: RightTab
  rightPanelOpen: boolean
  errorBanner: string | null
  toggleTheme(): void
  initialize(): () => void
  refreshSessions(): void
  loadMoreSessions(): void
  setFilter(value: string): void
  setSearchOpen(open: boolean): void
  setSettingsOpen(open: boolean): void
  openSession(session: SessionMeta): Promise<void>
  openNew(group: ProjectGroup): Promise<void>
  openNewFromDialog(): Promise<void>
  closeTab(ptyId: string): Promise<void>
  setActiveTab(ptyId: string): void
  setLeftView(view: LeftView): void
  refreshExplorerShortcuts(): Promise<void>
  openFilePreview(path: string, name: string): void
  setActiveFileTab(path: string): void
  closeFileTab(path: string): void
  closeAllFileTabs(): void
  openNewSessionAtPath(path: string): Promise<void>
  setRightTab(tab: RightTab): void
  setRightPanelOpen(open: boolean): void
  setErrorBanner(message: string | null): void
}

interface Connection {
  api: WorkbenchApi
  query: number
  timer?: ReturnType<typeof setTimeout>
  dirty: boolean
  loadedPages: number
  exited: Set<string>
  closing: Set<string>
  selection: number
  pickingDirectory?: boolean
  loadingExplorer?: boolean
}

let connection: Connection | undefined

// Preserve the existing exact-ID owner while it remains bound, as in PtyManager.
function getOwners(tabs: PtyTabState[], previous: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  const live = new Map(tabs.map((tab) => [tab.ptyId, tab.sessionId]))
  const owners = new Map([...previous].filter(([id, ptyId]) => live.get(ptyId) === id))
  for (const { sessionId, ptyId } of tabs) if (sessionId && !owners.has(sessionId)) owners.set(sessionId, ptyId)
  return owners
}

export const useWorkbench = create<State>((set, get) => {
  function scheduleRefresh(current: Connection): void {
    if (current.timer || get().loadingSessions) return
    current.timer = setTimeout(() => void querySessions(current), 150)
  }

  async function querySessions(current: Connection, more = false): Promise<void> {
    clearTimeout(current.timer)
    current.timer = undefined
    current.dirty = false
    const query = ++current.query
    const { projectKey, filter, order, nextCursor, sessions } = get()
    let cursor = more ? nextCursor : null
    let projects = get().projects
    const results = new Map((more ? sessions : []).map(item => [item.sessionKey, item]))
    const valid = () => connection === current && current.query === query
    const requestedPages = more ? 1 : Math.max(1, current.loadedPages)
    let pages = 0
    set({ loadingSessions: true })
    try {
      do {
        const page = await current.api.sessions.list({ projectKey: projectKey ?? undefined, filter, order, ...(cursor ? { cursor } : {}) })
        if (!valid()) return
        if (page.projects) projects = page.projects
        for (const item of page.sessions) results.set(item.sessionKey, item)
        cursor = page.nextCursor
        pages++
      } while (cursor && pages < requestedPages)
      current.loadedPages = more ? current.loadedPages + pages : pages
      const titles = new Map(get().sessionTitles)
      for (const session of results.values()) {
        const title = session.title || session.summary
        if (title) titles.set(session.sessionKey, title)
      }
      set({ projects, sessions: [...results.values()], nextCursor: cursor, sessionTitles: titles })
      if (get().errorBanner === '无法读取会话索引，请重试。') set({ errorBanner: null })
    } catch {
      if (valid()) set({ errorBanner: '无法读取会话索引，请重试。' })
    } finally {
      if (valid()) {
        set({ loadingSessions: false })
        if (current.dirty) scheduleRefresh(current)
      }
    }
  }

  function updateTab(state: PtyTabState): void {
    const { tabs, sessionOwners, activePtyId } = get()
    const index = tabs.findIndex((tab) => tab.ptyId === state.ptyId)
    const next = index < 0 ? [...tabs, state] : tabs.map((tab, i) => i === index ? state : tab)
    set({ tabs: next, sessionOwners: getOwners(next, sessionOwners), activePtyId: activePtyId ?? state.ptyId })
  }

  function removeTab(ptyId: string): void {
    forgetPtyOutput(ptyId)
    const { tabs, activePtyId, launchLabels, sessionOwners } = get()
    const index = tabs.findIndex((tab) => tab.ptyId === ptyId)
    if (index < 0) return
    const next = tabs.filter((tab) => tab.ptyId !== ptyId)
    const labels = new Map(launchLabels)
    labels.delete(ptyId)
    const nextPtyId = activePtyId === ptyId ? (next[index] ?? next.at(-1))?.ptyId ?? null : activePtyId
    set({ tabs: next, sessionOwners: getOwners(next, sessionOwners), launchLabels: labels, activePtyId: nextPtyId })
  }

  async function refreshExplorerShortcuts(): Promise<void> {
    const current = connection
    if (!current || current.loadingExplorer) return
    current.loadingExplorer = true
    set({ explorerLoading: true, explorerError: null })
    try {
      const explorerShortcuts = await current.api.explorer.getShortcuts()
      if (connection === current) set({ explorerShortcuts })
    } catch {
      if (connection === current) set({ explorerError: '无法读取目录列表，请重试。' })
    } finally {
      current.loadingExplorer = false
      if (connection === current) set({ explorerLoading: false })
    }
  }

  async function open(request: (api: WorkbenchApi) => Promise<PtyTabState | null>, label?: LaunchLabel): Promise<void> {
    const current = connection
    if (!current) return
    const selection = ++current.selection
    try {
      const state = await request(current.api)
      if (!state || connection !== current || current.exited.has(state.ptyId)) return
      if (label) {
        const labels = new Map(get().launchLabels)
        labels.set(state.ptyId, label)
        set({ launchLabels: labels })
      }
      // A bridge event may already have delivered a newer binding than invoke's reply.
      if (!get().tabs.some((tab) => tab.ptyId === state.ptyId)) updateTab(state)
      if (selection === current.selection) get().setActiveTab(state.ptyId)
    } catch {
      if (connection === current) set({ errorBanner: '无法启动终端，请检查 Pi、终端启动设置、桥接扩展和工作目录。' })
    }
  }

  return {
    theme: getStoredTheme(),
    status: null,
    projectKey: null,
    projects: [],
    filter: '',
    order: getStoredOrder(),
    searchOpen: false,
    settingsOpen: false,
    sessions: [],
    nextCursor: null,
    loadingSessions: true,
    tabs: [],
    activePtyId: null,
    leftView: 'sessions',
    explorerShortcuts: null,
    explorerLoading: false,
    explorerError: null,
    fileTabs: [],
    activeFilePath: null,
    filePreviewRequest: 0,
    focusRequest: 0,
    sessionOwners: new Map(),
    sessionTitles: new Map(),
    launchLabels: new Map(),
    subagents: [],
    rightTab: 'files',
    rightPanelOpen: true,
    errorBanner: null,
    toggleTheme() {
      const theme = get().theme === 'dark' ? 'watercolor-light' : 'dark'
      set({ theme })
      try { localStorage.setItem(themeKey, theme) } catch { /* Keep the in-memory preference. */ }
    },
    initialize() {
      const api = window.workbench
      const current: Connection = { api, query: 0, dirty: false, loadedPages: 0, exited: new Set(), closing: new Set(), selection: 0 }
      connection = current
      const valid = () => connection === current
      const fail = (message: string) => { if (valid()) set({ errorBanner: message }) }
      let receivedRuns = false
      const selected = recall<string | null>('selected', null)
      const tabOrder = recall<string[]>('order', [])
      const unsubscribe = [
        connectPtyOutput(api.pty),
        api.sessions.onChange(() => {
          if (!valid()) return
          current.dirty = true
          scheduleRefresh(current)
        }),
        api.pty.onState((state) => {
          if (!valid() || current.exited.has(state.ptyId)) return
          updateTab(state)
          if (state.closeFailed) fail('无法确认终端进程已退出，请重试关闭或在设置中查看诊断日志。')
        }),
        api.pty.onExit(({ ptyId, exitCode }) => {
          if (!valid()) return
          // Main keeps an ended tab until dismissal. An exit event always removes it.
          const ended = get().tabs.some(tab => tab.ptyId === ptyId && tab.exitNotice)
          current.exited.add(ptyId)
          removeTab(ptyId)
          if (exitCode !== 0 && !ended && !current.closing.has(ptyId)) fail(`终端已退出（代码 ${exitCode}）。`)
        }),
        api.subagents.onChange((subagents) => {
          if (valid()) { receivedRuns = true; set({ subagents }) }
        }),
      ]
      void api.getStatus().then((status) => { if (valid()) set({ status }) }, () => fail('无法读取本机环境状态。'))
      void api.pty.list().then((tabs) => {
        if (!valid()) return
        const existing = new Map(get().tabs.map((tab) => [tab.ptyId, tab]))
        const live = new Map(tabs.filter(tab => !current.exited.has(tab.ptyId)).map(tab => [tab.ptyId, tab]))
        for (const [id, tab] of existing) live.set(id, tab)
        const ids = [...new Set([...tabOrder.filter(id => live.has(id)), ...live.keys()])]
        const next = ids.map(id => live.get(id)!)
        const active = !current.selection && selected && live.has(selected) ? selected : get().activePtyId
        set({ tabs: next, sessionOwners: getOwners(next, get().sessionOwners),
          activePtyId: active && live.has(active) ? active : ids[0] ?? null,
          launchLabels: new Map([...get().launchLabels].filter(([id]) => live.has(id))) })
      }, () => fail('无法加载终端列表。'))
      void api.subagents.list().then((subagents) => {
        if (valid() && !receivedRuns) set({ subagents })
      }, () => fail('无法加载子代理任务。'))
      void querySessions(current)
      if (get().leftView === 'explorer') void refreshExplorerShortcuts()
      return () => {
        if (valid()) connection = undefined
        clearTimeout(current.timer)
        for (const stop of unsubscribe) stop()
      }
    },
    refreshSessions() { if (connection) void querySessions(connection) },
    loadMoreSessions() {
      if (connection && !get().loadingSessions && get().nextCursor) void querySessions(connection, true)
    },
    selectProject(projectKey) {
      if (get().projectKey === projectKey) return
      set({ projectKey, filter: '', sessions: [], nextCursor: null })
      if (connection) {
        connection.loadedPages = 0
        void querySessions(connection)
      }
    },
    setOrder(order) {
      try { localStorage.setItem(orderKey, JSON.stringify(order)) } catch { /* Keep it for this window. */ }
      set({ order, sessions: [], nextCursor: null })
      if (connection) {
        connection.loadedPages = 0
        void querySessions(connection)
      }
    },
    setFilter(filter) {
      if (filter === get().filter) return
      const current = connection
      set({ filter, sessions: [], nextCursor: null, loadingSessions: true })
      if (!current) return
      current.query++
      current.loadedPages = 0
      clearTimeout(current.timer)
      current.timer = setTimeout(() => void querySessions(current), 200)
    },
    setSearchOpen(searchOpen) { if (!searchOpen || !get().settingsOpen) set({ searchOpen }) },
    setSettingsOpen(settingsOpen) { set(settingsOpen ? { settingsOpen, searchOpen: false } : { settingsOpen }) },
    async openSession(session) {
      const { tabs, sessionOwners, status } = get()
      const existing = sessionOwners.get(session.sessionId) ?? tabs.find((tab) => tab.sessionKey === session.sessionKey)?.ptyId
      if (existing && !connection?.closing.has(existing)) { get().setActiveTab(existing); return }
      if (!session.cwdExists || !status?.piAvailable || !status.bridgeAvailable) return
      await open((api) => api.pty.openSession({ sessionKey: session.sessionKey }),
        { title: session.title || session.summary, cwd: session.cwd })
    },
    async openNew(group) {
      const { status } = get()
      if (!group.cwdExists || !status?.piAvailable || !status.bridgeAvailable) return
      await open((api) => api.pty.openNew({ projectKey: group.projectKey }), { title: '', cwd: group.cwd })
    },
    async openNewFromDialog() {
      const current = connection
      const { status } = get()
      if (!current || current.pickingDirectory || !status?.piAvailable || !status.bridgeAvailable) return
      current.pickingDirectory = true
      try {
        await open((api) => api.pty.pickAndOpenNew())
      } finally {
        current.pickingDirectory = false
      }
    },
    async closeTab(ptyId) {
      const current = connection
      if (!current || current.closing.has(ptyId)) return
      if (current.exited.has(ptyId)) { removeTab(ptyId); return }
      current.closing.add(ptyId)
      try {
        if (!await current.api.pty.close({ ptyId })) return
        if (connection === current) { current.exited.add(ptyId); removeTab(ptyId) }
      } catch {
        if (connection === current) set({ errorBanner: '无法确认终端进程已退出，已保留标签页。请重试关闭或在设置中查看诊断日志。' })
      } finally {
        current.closing.delete(ptyId)
      }
    },
    setActiveTab(activePtyId) {
      if (!get().tabs.some((tab) => tab.ptyId === activePtyId)) return
      if (connection) connection.selection++
      set(({ focusRequest }) => ({ activePtyId, focusRequest: focusRequest + 1 }))
    },
    setLeftView(leftView) {
      if (leftView === get().leftView) return
      set({ leftView })
      if (leftView === 'explorer') void refreshExplorerShortcuts()
    },
    refreshExplorerShortcuts,
    openFilePreview(path, name) {
      const { fileTabs, filePreviewRequest } = get()
      set({
        fileTabs: fileTabs.some((tab) => tab.path === path) ? fileTabs : [...fileTabs, { path, name }],
        activeFilePath: path,
        filePreviewRequest: filePreviewRequest + 1,
      })
    },
    setActiveFileTab(path) {
      if (get().fileTabs.some((tab) => tab.path === path)) set({ activeFilePath: path })
    },
    closeFileTab(path) {
      const { fileTabs, activeFilePath } = get()
      const index = fileTabs.findIndex((tab) => tab.path === path)
      if (index < 0) return
      const next = fileTabs.filter((tab) => tab.path !== path)
      set({ fileTabs: next, activeFilePath: activeFilePath === path ? (next[index] ?? next.at(-1))?.path ?? null : activeFilePath })
    },
    closeAllFileTabs() { set({ fileTabs: [], activeFilePath: null }) },
    async openNewSessionAtPath(path) {
      await open((api) => api.explorer.openNewSessionAtPath({ path }), { title: '', cwd: path })
    },
    setRightTab(rightTab) { set({ rightTab }) },
    setRightPanelOpen(rightPanelOpen) { set({ rightPanelOpen }) },
    setErrorBanner(errorBanner) { set({ errorBanner }) },
  }
})

export function restoreWorkbench(): void {
  useWorkbench.setState({
    projectKey: recall<string | null>('projectKey', null), filter: recall('filter', ''), leftView: recall<LeftView>('leftView', 'sessions'),
    rightTab: recall<RightTab>('rightTab', 'files'), rightPanelOpen: recall('rightPanelOpen', true),
    fileTabs: recall<FileTab[]>('fileTabs', []), activeFilePath: recall<string | null>('activeFilePath', null),
    launchLabels: new Map(recall<[string, LaunchLabel][]>('labels', [])),
    searchOpen: recall('searchOpen', false),
  })
  useWorkbench.subscribe((state, prev) => {
    for (const key of ['projectKey', 'filter', 'leftView', 'rightTab', 'rightPanelOpen', 'fileTabs', 'activeFilePath', 'searchOpen'] as const) {
      if (state[key] !== prev[key]) remember(key, state[key])
    }
    if (state.activePtyId !== prev.activePtyId) remember('selected', state.activePtyId)
    if (state.tabs !== prev.tabs) remember('order', state.tabs.map(tab => tab.ptyId))
    if (state.launchLabels !== prev.launchLabels) remember('labels', [...state.launchLabels])
  })
}

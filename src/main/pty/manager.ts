import { failureCode, record } from '../diagnostics'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { stopGroup } from './stop'
import { spawn, type IDisposable, type IPty } from 'node-pty'
import type { ShellPreset, PiBridgeSnapshotV1, PtyExit, PtyTabState } from '../../shared/protocol'
import type { LoginEnvironment } from '../env'
import { registerReadRoot, resolveWorkingDirectory } from '../fs-boundary'
import type { SessionsClient } from '../sessions/client'
import type { ResolvedSession } from '../sessions/messages'
import { isSessionPath, makeKey } from '../sessions/paths'
import type { SettingsStore } from '../settings/store'
import { PtyBridge } from './bridge'
import { interactiveShell, resolvePtyLaunch } from './launch'
import { TerminalScreen, type PtyOutputBatch } from './screen'

const MAX_TABS = 32
interface PtyEvents {
  output: [PtyOutputBatch]
  exit: [PtyExit]
  state: [PtyTabState]
  bindings: []
  spawn: [cwd: string]
}

interface Tab {
  state: PtyTabState
  terminal?: IPty
  subscriptions: IDisposable[]
  reservation?: ResolvedSession
  path?: string
  reportedFile?: string | null
  seq: number
  closing?: Promise<void>
  deferred?: PiBridgeSnapshotV1
  exit?: PtyExit
  notice?: string
  discard: boolean
  cleaned: boolean
  screen: TerminalScreen
}

interface Options {
  sessions: SessionsClient
  sessionsRoot: string
  environment: Promise<LoginEnvironment>
  bridgePath: Promise<string | null>
  settings: SettingsStore
}

export class PtyManager extends EventEmitter<PtyEvents> {
  private readonly tabs = new Map<string, Tab>()
  private readonly bySessionId = new Map<string, Tab>()
  private readonly byPath = new Map<string, Tab>()
  private outputReady = false
  private stopping?: Promise<void>
  private disposal?: Promise<void>

  static async create(options: Options): Promise<PtyManager> {
    let manager: PtyManager
    const bridge = await PtyBridge.create((snapshot) => { manager.applySnapshot(snapshot) })
    manager = new PtyManager(bridge, options)
    return manager
  }

  private constructor(private readonly bridge: PtyBridge, private readonly options: Options) { super() }

  list(): PtyTabState[] {
    return [...this.tabs.values()].filter((tab) => !tab.discard).map((tab) => tab.state)
  }

  getCwd(ptyId: string): string | null {
    const tab = this.tabs.get(ptyId)
    // Only use the latest verified Pi bridge binding, not the launch directory or history.
    return tab?.terminal && !tab.closing ? tab.state.cwd : null
  }

  ptyForSession(sessionId: string): string | null { return this.bySessionId.get(sessionId)?.state.ptyId ?? null }

  async openSession(sessionKey: string): Promise<PtyTabState> {
    const resolved = await this.options.sessions.resolveSession(sessionKey)
    if (!resolved) throw new Error('Session is no longer indexed')
    const [cwd, path] = await Promise.all([
      this.workingDirectory(resolved.cwd),
      this.validSessionPath(resolved.path).catch(() => { throw new Error('Session file is no longer readable') }),
    ])
    const launch = await this.launchOptions()
    if (this.stopping || this.disposal) throw new Error('Terminal manager is closed')
    return this.spawn(cwd, launch, { ...resolved, path })
  }

  async openNew(projectKey: string): Promise<PtyTabState> {
    const project = await this.options.sessions.resolveProject(projectKey)
    if (!project) throw new Error('Project is no longer indexed')
    return this.openNewInDirectory(project.cwd)
  }

  async openNewInDirectory(directory: string, { requireCanonical = false } = {}): Promise<PtyTabState> {
    const launch = await this.launchOptions()
    const cwd = await this.workingDirectory(directory)
    if (requireCanonical && cwd !== directory) throw new Error('Project working directory changed')
    return this.spawn(cwd, launch)
  }

  private async workingDirectory(cwd: string): Promise<string> {
    return resolveWorkingDirectory(cwd).catch(() => { throw new Error('Project working directory is unavailable') })
  }

  processes() {
    return [...this.tabs.values()].flatMap(tab => tab.terminal && !tab.exit
      ? [{ pid: tab.terminal.pid, name: tab.state.shell ?? 'Pi' }] : [])
  }

  async openShell(directory: string, shell: ShellPreset): Promise<PtyTabState> {
    const cwd = await this.workingDirectory(directory)
    if (cwd !== directory) throw new Error('Working directory changed')
    const { env } = await this.options.environment
    return this.spawn(cwd, { env, shell })
  }

  async validSessionPath(candidate: string): Promise<string> {
    const root = await registerReadRoot(this.options.sessionsRoot)
    const path = await root.resolvePath(candidate)
    if (!isSessionPath(root.root, path)) throw new Error('Invalid session path')
    // Open a verified regular file (without consuming its contents) before using its path.
    return root.withFile(candidate, async (_file, _stats, verified) => verified)
  }

  private async launchOptions(): Promise<{ piPath: string; bridgePath: string; env: Readonly<NodeJS.ProcessEnv> }> {
    const [environment, bridgePath] = await Promise.all([this.options.environment, this.options.bridgePath])
    if (!environment.piPath) throw new Error('Pi was not found; check its installation and your login shell PATH')
    if (!bridgePath) throw new Error('Pi bridge extension is unavailable')
    return { piPath: environment.piPath, bridgePath, env: environment.env }
  }

  private reservedTab({ sessionId, path }: ResolvedSession): Tab | undefined {
    return this.bySessionId.get(sessionId) ?? this.byPath.get(path) ??
      [...this.tabs.values()].find((tab) => tab.reservation &&
        (tab.reservation.sessionId === sessionId || tab.reservation.path === path))
  }

  private async reuse(tab: Tab, reservation: ResolvedSession): Promise<PtyTabState> {
    if (!tab.closing) return tab.state
    await tab.closing
    return this.openSession(makeKey('session', reservation.path))
  }

  private async spawn(cwd: string, launch: Awaited<ReturnType<PtyManager['launchOptions']>> | { env: Readonly<NodeJS.ProcessEnv>; shell: ShellPreset }, reservation?: ResolvedSession): Promise<PtyTabState> {
    if (this.stopping || this.disposal) throw new Error('Terminal manager is closed')
    const existing = reservation && this.reservedTab(reservation)
    if (existing && reservation) return this.reuse(existing, reservation)
    const args = 'bridgePath' in launch ? ['-e', launch.bridgePath] : []
    const shell = 'shell' in launch ? launch.shell : undefined
    if (reservation) args.push('--session', reservation.path)
    const settings = this.options.settings.get().settings
    const mode = shell ?? (settings.terminal.mode === 'direct' ? 'Direct' : settings.terminal.shell)
    const command = await ('shell' in launch
      ? interactiveShell(launch.env, { ...settings, terminal: { ...settings.terminal, shell: launch.shell } })
      : resolvePtyLaunch(launch.piPath, args, launch.env, settings)).catch(error => {
      record('launch-resolution-failed', { mode, reason: failureCode(error) })
      throw error
    })
    if (this.stopping || this.disposal) throw new Error('Terminal manager is closed')
    // Check again after resolving the executable. The reservation and spawn below are synchronous.
    const concurrent = reservation && this.reservedTab(reservation)
    if (concurrent && reservation) return this.reuse(concurrent, reservation)
    if (this.tabs.size >= MAX_TABS) throw new Error('Too many terminal tabs')
    const ptyId = randomUUID()
    const signal = shell ? undefined : this.bridge.allocate(ptyId)
    const tab: Tab = {
      state: { ptyId, sessionKey: null, sessionId: null, cwd: shell ? cwd : null, turnStatus: null, ...(shell && { shell }) },
      subscriptions: [], reservation, seq: 0, discard: false, cleaned: false,
      screen: new TerminalScreen(ptyId, {
        output: batch => this.emit('output', batch),
        throttle: paused => {
          if (tab.terminal && !tab.exit) {
            if (paused) tab.terminal.pause()
            else tab.terminal.resume()
          }
        },
        reply: data => {
          if (!tab.exit && !tab.closing) tab.terminal?.write(data)
        },
        drained: () => this.finish(tab),
      }),
    }
    this.tabs.set(ptyId, tab)
    try {
      const started = performance.now()
      const terminal = spawn(command.file, command.args, {
        cwd, cols: 80, rows: 24, name: 'xterm-256color',
        env: { ...command.env, TERM: 'xterm-256color', ...(signal && { PI_WORKBENCH_PTY_ID: ptyId, PI_WORKBENCH_SIGNAL_FILE: signal }) },
      })
      tab.terminal = terminal
      record('started', { ptyId, pid: terminal.pid, mode, runtime: command.runtime })
      tab.subscriptions.push(terminal.onData((data) => tab.screen.write(data)), terminal.onExit((event) => {
        tab.exit = { ptyId, exitCode: event.exitCode, signal: event.signal }
        const elapsed = Math.round(performance.now() - started)
        record('exit', { ptyId, code: event.exitCode, elapsedMs: elapsed })
        if (!tab.closing && (!this.outputReady || event.exitCode !== 0 || (process.platform === 'win32' && elapsed < 10000))) {
          tab.notice = `进程已退出 · 代码 ${event.exitCode} · ${mode} · ${command.runtime} · ${elapsed} ms`
        }
        if (!tab.closing) void this.beginClose(tab, false).catch(() => {
          this.emit('state', { ...tab.state, closeFailed: true })
        })
      }))
    } catch (error) {
      record('spawn-failed', { ptyId, mode, runtime: command.runtime, reason: failureCode(error) })
      void this.beginClose(tab, true).catch(() => record('spawn-cleanup-failed', { ptyId }))
      throw new Error(shell ? 'Could not start Shell' : 'Could not start the Pi terminal')
    }
    if (this.outputReady) tab.screen.connect(true)
    if (!shell) this.emit('spawn', cwd)
    return tab.state
  }

  private setOwner(index: Map<string, Tab>, field: (tab: Tab) => string | null | undefined,
    tab: Tab, previous: string | null | undefined, next: string | null | undefined): void {
    if (previous === next) return
    if (previous && index.get(previous) === tab) {
      const other = [...this.tabs.values()].find((item) => item !== tab && field(item) === previous)
      if (other) index.set(previous, other)
      else index.delete(previous)
    }
    if (next && !index.has(next)) index.set(next, tab)
  }

  private bind(tab: Tab, state: PtyTabState, path?: string): void {
    const previous = tab.state
    const previousPath = tab.path
    tab.state = state
    tab.path = path
    tab.reservation = undefined
    this.setOwner(this.bySessionId, (item) => item.state.sessionId, tab, previous.sessionId, state.sessionId)
    this.setOwner(this.byPath, (item) => item.path, tab, previousPath, path)
    if (previous.sessionId !== state.sessionId) this.emit('bindings')
    if (state.sessionId !== previous.sessionId || state.sessionKey !== previous.sessionKey ||
        state.cwd !== previous.cwd || state.turnStatus !== previous.turnStatus) {
      this.emit('state', state)
    }
  }

  private applySnapshot(snapshot: PiBridgeSnapshotV1): void {
    const tab = this.tabs.get(snapshot.ptyId)
    if (!tab || tab.state.shell || tab.seq >= snapshot.seq) return
    if (tab.closing) {
      if (!tab.deferred || tab.deferred.seq < snapshot.seq) tab.deferred = snapshot
      return
    }
    tab.seq = snapshot.seq
    // Commit the verified session ID immediately. Resolve file metadata separately; stale completions are ignored.
    const file = snapshot.sessionFile
    const path = file && (file === tab.reportedFile ? tab.path :
      file === tab.reservation?.path ? tab.reservation.path : undefined) || undefined
    tab.reportedFile = file
    this.bind(tab, {
      ptyId: snapshot.ptyId, sessionKey: path ? makeKey('session', path) : null,
      sessionId: snapshot.sessionId, cwd: snapshot.cwd, turnStatus: snapshot.turnStatus,
    }, path)
    if (file && !path) void this.validSessionPath(file).then((verified) => {
      if (!tab.closing && tab.seq === snapshot.seq) this.bind(tab, {
        ...tab.state, sessionKey: makeKey('session', verified),
      }, verified)
    }).catch(() => { /* A file outside the index boundary cannot be used as a session key. */ })
  }

  private liveTerminal(ptyId: string): IPty {
    const tab = this.tabs.get(ptyId)
    if (!tab?.terminal || tab.closing || tab.exit) throw new Error('Terminal tab is unavailable')
    return tab.terminal
  }

  write(ptyId: string, data: string): void { this.liveTerminal(ptyId).write(data) }
  resize(ptyId: string, cols: number, rows: number): void {
    // Layout notifications can arrive after the tab starts closing or is removed.
    const tab = this.tabs.get(ptyId)
    if (!tab?.terminal || tab.closing || tab.exit) return
    tab.terminal.resize(cols, rows)
    tab.screen.resize(cols, rows)
  }

  setOutputReady(ready: boolean): void {
    if (ready === this.outputReady) return
    this.outputReady = ready
    for (const tab of this.tabs.values()) {
      if (!ready && tab.exit && !tab.discard) tab.notice ??= `进程已退出 · 代码 ${tab.exit.exitCode}`
      tab.screen.connect(ready)
    }
  }

  acknowledge(ptyId: string, seq: number): void {
    this.tabs.get(ptyId)?.screen.acknowledge(seq)
  }

  close(ptyId: string): Promise<void> {
    const tab = this.tabs.get(ptyId)
    return tab ? this.beginClose(tab, true) : Promise.resolve()
  }

  // Keep the binding, pending reservation and subscriptions until shutdown succeeds.
  // Reopen requests wait for this promise instead of launching another writer.
  private beginClose(tab: Tab, discard: boolean): Promise<void> {
    if (tab.cleaned) {
      if (discard) this.discardOutput(tab)
      this.finish(tab)
      return Promise.resolve()
    }
    if (tab.closing) {
      if (discard) return tab.closing.then(() => { this.discardOutput(tab); this.finish(tab) })
      return tab.closing
    }
    const { ptyId } = tab.state
    const terminal = tab.terminal
    record('closing', { ptyId, pid: terminal?.pid })
    tab.closing = Promise.resolve().then(async () => {
      if (terminal) await stopGroup(terminal, () => tab.exit !== undefined)
    }).catch(error => {
      tab.closing = undefined
      record('stop-failed', { ptyId, pid: terminal?.pid, reason: failureCode(error) })
      const snapshot = tab.deferred
      tab.deferred = undefined
      if (snapshot && !tab.exit) this.applySnapshot(snapshot)
      throw error
    }).then(async () => {
      if (discard) this.discardOutput(tab)
      for (const subscription of tab.subscriptions) subscription.dispose()
      if (!tab.state.shell) {
        this.bridge.forget(ptyId)
        this.bind(tab, { ptyId, sessionKey: null, sessionId: null, cwd: null, turnStatus: null })
        await this.bridge.cleanup(ptyId).catch(() => record('signal-cleanup-failed', { ptyId }))
      }
      tab.cleaned = true
      this.finish(tab)
      record('closed', { ptyId })
    })
    return tab.closing
  }

  private discardOutput(tab: Tab): void {
    tab.discard = true
    tab.screen.dispose()
  }

  private finish(tab: Tab): void {
    if (!tab.cleaned || (!tab.discard && (!this.outputReady || !tab.screen.idle))) return
    const { ptyId } = tab.state
    if (tab.notice && !tab.discard) {
      if (!tab.state.exitNotice) {
        tab.state = { ...tab.state, exitNotice: tab.notice }
        this.emit('state', tab.state)
      }
      return
    }
    tab.screen.dispose()
    if (this.tabs.delete(ptyId) && tab.terminal) this.emit('exit', tab.exit ?? { ptyId, exitCode: -1 })
  }

  // Freeze launches during window shutdown. Failed tabs stay live and retryable.
  stopAll(): Promise<void> {
    if (this.stopping) return this.stopping
    this.stopping = Promise.allSettled([...this.tabs.values()].map(tab => this.beginClose(tab, true)))
      .then(results => {
        if (results.some(result => result.status === 'rejected')) {
          this.stopping = undefined
          throw new Error('Some terminals are still open')
        }
      })
    return this.stopping
  }

  closeAll(): Promise<void> {
    if (this.disposal) return this.disposal
    this.outputReady = false
    return this.disposal = this.stopAll().finally(() => this.bridge.dispose()).finally(() => this.removeAllListeners())
  }
}

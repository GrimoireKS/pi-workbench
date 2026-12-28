import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn, type IDisposable, type IPty } from 'node-pty'
import type { PiBridgeSnapshotV1, PtyExit, PtyOutput, PtyTabState } from '../../shared/protocol'
import type { LoginEnvironment } from '../env'
import { registerReadRoot, resolveWorkingDirectory } from '../fs-boundary'
import type { SessionsClient } from '../sessions/client'
import type { ResolvedSession } from '../sessions/messages'
import { isSessionPath, makeKey } from '../sessions/paths'
import type { SettingsStore } from '../settings/store'
import { PtyBridge } from './bridge'
import { resolvePtyLaunch, windowsSystemFile } from './launch'

const MAX_TABS = 32
const OUTPUT_HIGH_WATER = 256 * 1024 // UTF-16 units; node-pty may finish a read after pause().
const OUTPUT_LOW_WATER = OUTPUT_HIGH_WATER / 2
const OUTPUT_BATCH = 32 * 1024

export interface PtyOutputBatch extends PtyOutput { seq: number }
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
  exit?: PtyExit
  discard: boolean
  cleaned: boolean
  chunks: string[]
  buffered: number
  paused: boolean
  outputSeq: number
  inFlight?: PtyOutputBatch
}

interface Options {
  sessions: SessionsClient
  sessionsRoot: string
  environment: Promise<LoginEnvironment>
  bridgePath: Promise<string | null>
  settings: SettingsStore
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid
}

function sendGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  // node-pty uses POSIX_SPAWN_SETSID on macOS and forkpty/login_tty on Linux.
  // Only call this with a PID obtained from a successful spawn above.
  if (!validPid(pid)) return false
  try { process.kill(-pid, signal); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    return false
  }
}

async function stopGroup(pid: number, terminal: IPty, hasExited: () => boolean): Promise<void> {
  if (process.platform === 'win32') {
    if (hasExited()) return
    try {
      if (!validPid(pid)) return
      // Run taskkill while the root PID is still available, including when node-pty has not
      // received its first data event yet and would defer terminal.kill().
      await new Promise<void>((resolve, reject) => {
        execFile(windowsSystemFile('taskkill.exe', process.env), ['/PID', String(pid), '/T', '/F'],
          { windowsHide: true, timeout: 2500 }, (error) => error ? reject(error) : resolve())
      })
    } catch (error) {
      if (hasExited()) return
      // taskkill diagnostics are localized. Probe only the positive PID to identify a normal exit race.
      try { process.kill(pid, 0) } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code === 'ESRCH') return
      }
      throw error
    } finally {
      if (!hasExited()) terminal.kill()
    }
    return
  }
  if (!sendGroup(pid, 'SIGTERM')) return
  const deadline = performance.now() + 2000
  while (sendGroup(pid, 0)) {
    if (performance.now() >= deadline) { sendGroup(pid, 'SIGKILL'); return }
    await delay(Math.min(50, Math.max(1, deadline - performance.now())))
  }
}

export class PtyManager extends EventEmitter<PtyEvents> {
  private readonly tabs = new Map<string, Tab>()
  private readonly bySessionId = new Map<string, Tab>()
  private readonly byPath = new Map<string, Tab>()
  private outputReady = false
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
    if (this.disposal) throw new Error('Terminal manager is closed')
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

  private async validSessionPath(candidate: string): Promise<string> {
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
      [...this.tabs.values()].find((tab) => !tab.closing && tab.reservation &&
        (tab.reservation.sessionId === sessionId || tab.reservation.path === path))
  }

  private async spawn(cwd: string, launch: Awaited<ReturnType<PtyManager['launchOptions']>>, reservation?: ResolvedSession): Promise<PtyTabState> {
    if (this.disposal) throw new Error('Terminal manager is closed')
    const existing = reservation && this.reservedTab(reservation)
    if (existing) return existing.state
    const args = ['-e', launch.bridgePath]
    if (reservation) args.push('--session', reservation.path)
    const settings = this.options.settings.get().settings
    const command = await resolvePtyLaunch(launch.piPath, args, launch.env, settings)
    if (this.disposal) throw new Error('Terminal manager is closed')
    // Check again after resolving the executable. The reservation and spawn below are synchronous.
    const concurrent = reservation && this.reservedTab(reservation)
    if (concurrent) return concurrent.state
    if (this.tabs.size >= MAX_TABS) throw new Error('Too many terminal tabs')
    const ptyId = randomUUID()
    const signal = this.bridge.allocate(ptyId)
    const tab: Tab = {
      state: { ptyId, sessionKey: null, sessionId: null, cwd: null, turnStatus: null },
      subscriptions: [], reservation, seq: 0, discard: false, cleaned: false,
      chunks: [], buffered: 0, paused: false, outputSeq: 0,
    }
    this.tabs.set(ptyId, tab)
    try {
      const started = performance.now()
      const terminal = spawn(command.file, command.args, {
        cwd, cols: 80, rows: 24, name: 'xterm-256color',
        env: { ...command.env, TERM: 'xterm-256color', PI_WORKBENCH_PTY_ID: ptyId, PI_WORKBENCH_SIGNAL_FILE: signal },
      })
      tab.terminal = terminal
      tab.subscriptions.push(terminal.onData((data) => this.queueOutput(tab, data)), terminal.onExit((event) => {
        tab.exit = { ptyId, exitCode: event.exitCode, signal: event.signal }
        const elapsed = Math.round(performance.now() - started)
        if (process.platform === 'win32' && !tab.discard && (event.exitCode !== 0 || elapsed < 10000)) {
          const mode = settings.terminal.mode === 'direct' ? 'Direct' : settings.terminal.shell
          tab.exit.notice = `进程已退出 · 代码 ${event.exitCode} · ${mode} · ${command.runtime} · ${elapsed} ms`
        }
        void this.beginClose(tab, false)
      }))
    } catch {
      void this.beginClose(tab, true)
      throw new Error('Could not start the Pi terminal')
    }
    this.emit('spawn', cwd)
    return tab.state
  }

  private setOwner(index: Map<string, Tab>, field: (tab: Tab) => string | null | undefined,
    tab: Tab, previous: string | null | undefined, next: string | null | undefined): void {
    if (previous === next) return
    if (previous && index.get(previous) === tab) {
      const other = [...this.tabs.values()].find((item) => item !== tab && !item.closing && field(item) === previous)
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
    if (!tab || tab.closing || tab.seq >= snapshot.seq) return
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
    if (!tab?.terminal || tab.closing) throw new Error('Terminal tab is unavailable')
    return tab.terminal
  }

  write(ptyId: string, data: string): void { this.liveTerminal(ptyId).write(data) }
  resize(ptyId: string, cols: number, rows: number): void { this.liveTerminal(ptyId).resize(cols, rows) }

  private queueOutput(tab: Tab, data: string): void {
    if (!data || tab.discard) return
    tab.chunks.push(data)
    tab.buffered += data.length
    if (!tab.paused && tab.buffered >= OUTPUT_HIGH_WATER && !tab.exit) {
      tab.paused = true
      tab.terminal?.pause()
    }
    this.pump(tab)
  }

  private pump(tab: Tab): void {
    if (this.outputReady && !tab.inFlight && tab.chunks.length) {
      let length = 0
      let count = 0
      for (const chunk of tab.chunks) {
        length += chunk.length
        count++
        if (length >= OUTPUT_BATCH) break
      }
      tab.inFlight = { ptyId: tab.state.ptyId, data: tab.chunks.splice(0, count).join(''), seq: ++tab.outputSeq }
      this.emit('output', tab.inFlight)
    }
    this.finish(tab)
  }

  setOutputReady(ready: boolean): void {
    if (ready === this.outputReady) return
    this.outputReady = ready
    if (ready) for (const tab of this.tabs.values()) {
      if (tab.inFlight) this.emit('output', tab.inFlight)
      else this.pump(tab)
    }
  }

  acknowledge(ptyId: string, seq: number): void {
    const tab = this.tabs.get(ptyId)
    if (!tab || tab.inFlight?.seq !== seq) return
    tab.buffered -= tab.inFlight.data.length
    tab.inFlight = undefined
    if (tab.paused && tab.buffered <= OUTPUT_LOW_WATER && !tab.exit) {
      tab.paused = false
      tab.terminal?.resume()
    }
    this.pump(tab)
  }

  close(ptyId: string): Promise<void> {
    const tab = this.tabs.get(ptyId)
    return tab ? this.beginClose(tab, true) : Promise.resolve()
  }

  private beginClose(tab: Tab, discard: boolean): Promise<void> {
    if (discard) {
      tab.discard = true
      tab.chunks = []
      tab.inFlight = undefined
      tab.buffered = 0
      if (tab.paused && !tab.exit) tab.terminal?.resume()
      tab.paused = false
    }
    if (tab.closing) { this.finish(tab); return tab.closing }
    const { ptyId } = tab.state
    this.bridge.forget(ptyId)
    const terminal = tab.terminal
    tab.closing = Promise.resolve()
      .then(() => terminal && stopGroup(terminal.pid, terminal, () => tab.exit !== undefined))
      .catch(() => { console.warn('Could not clean up a Pi terminal process tree.') })
      .then(() => this.bridge.cleanup(ptyId)).finally(() => {
        for (const subscription of tab.subscriptions) subscription.dispose()
        tab.cleaned = true
        this.finish(tab)
      })
    this.bind(tab, { ptyId, sessionKey: null, sessionId: null, cwd: null, turnStatus: null })
    return tab.closing
  }

  private finish(tab: Tab): void {
    if (!tab.cleaned || tab.inFlight || tab.chunks.length) return
    const { ptyId } = tab.state
    if (this.tabs.delete(ptyId) && tab.terminal) this.emit('exit', tab.exit ?? { ptyId, exitCode: -1 })
  }

  closeAll(): Promise<void> {
    if (this.disposal) return this.disposal
    this.outputReady = false
    return this.disposal = Promise.allSettled([...this.tabs.values()].map((tab) => this.beginClose(tab, true)))
      .then(() => this.bridge.dispose()).finally(() => this.removeAllListeners())
  }
}

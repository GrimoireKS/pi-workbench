import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { watch } from 'chokidar'
import type { SubagentRunDto } from '../../shared/protocol'
import { isMissing, registerReadRoot, type ReadRoot } from '../fs-boundary'
import { makeKey } from '../sessions/paths'

const RUNS_DIR = 'async-subagent-runs'
const STATUS_FILE = 'status.json'
const MAX_STATUS_BYTES = 1024 * 1024
const RETRY_DELAYS = [100, 300, 1000] as const

type Snapshot = Omit<SubagentRunDto, 'elapsedMs'>
export interface RunDirectory {
  readonly path: string
  readonly boundary: ReadRoot
}
interface Run {
  directory: RunDirectory
  snapshot?: Snapshot
  reading?: Promise<void>
  retry?: NodeJS.Timeout
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, 256) || undefined : undefined
}

function time(value: unknown): number | null {
  const ms = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15 ? ms : null
}

function statusOf(state: string): Snapshot['status'] {
  switch (state) {
    case 'queued': case 'pending': return 'queued'
    case 'running': case 'paused': case 'partial': return state
    case 'complete': case 'completed': return 'completed'
    case 'failed': case 'rejected': return 'failed'
    case 'stopped': case 'cancelled': case 'canceled': return 'cancelled'
    default: return 'unknown'
  }
}

function normalize(value: unknown, runKey: string, id: string): Snapshot | undefined {
  const raw = record(value)
  if (!raw || (raw.runId !== undefined && raw.runId !== id)) return
  const state = label(raw.state) ?? label(raw.status)
  if (!state) return
  // Keep the exact ID for comparison. All paths in this JSON are ignored.
  const sessionId = typeof raw.sessionId === 'string' && raw.sessionId.length > 0 &&
    raw.sessionId.length <= 256 && !raw.sessionId.includes('\0') ? raw.sessionId : null
  const cwd = typeof raw.cwd === 'string' && isAbsolute(raw.cwd) && raw.cwd.length <= 4096 && !raw.cwd.includes('\0')
    ? resolve(raw.cwd) : null
  const steps: Snapshot['steps'] = []
  if (Array.isArray(raw.steps)) {
    // The plugin's log indices are the positions in its flattened steps array.
    raw.steps.slice(0, 1024).forEach((value: unknown, stepIndex: number) => {
      const step = record(value)
      if (step) steps.push({ stepIndex, name: label(step.label) ?? label(step.name) ??
        label(step.agent) ?? `步骤 ${stepIndex + 1}` })
    })
  }
  const startedAt = time(raw.startedAt)
  const end = time(raw.endedAt)
  return {
    runKey, sessionId, ptyId: null, cwd, steps, status: statusOf(state), startedAt,
    endedAt: end !== null && (startedAt === null || end >= startedAt) ? end : null,
    name: label(raw.name) ?? label(raw.workflowKey) ?? label(raw.agent) ?? steps[0]?.name ?? id,
  }
}

export class SubagentObserver {
  private readonly runs = new Map<string, Run>()
  private readonly configuredRoots = new Set<string>()
  private readonly configuredRoot: string | undefined
  private readonly watched = new Set<string>()
  private readonly events = new EventEmitter<{ changed: [SubagentRunDto[]] }>()
  private readonly watcher = watch([], {
    depth: 1, followSymlinks: false, ignoreInitial: true,
    ignored: (path, stats) => !!stats?.isFile() && basename(path) !== STATUS_FILE,
  })
  private readonly interval: NodeJS.Timeout
  private scheduled?: NodeJS.Timeout
  private scanning?: Promise<void>
  private again = false
  private dirty = false
  private stopped = false
  private disposal?: Promise<void>

  constructor(private readonly ptyManager: { ptyForSession(sessionId: string): string | null }, tempRoot?: string) {
    this.configuredRoot = tempRoot?.trim() || undefined
    if (this.configuredRoot && isAbsolute(this.configuredRoot)) this.configuredRoots.add(resolve(this.configuredRoot))
    this.watcher.on('all', (event, path) => {
      if ((basename(path) === STATUS_FILE && this.watched.has(dirname(dirname(path)))) ||
          ((event === 'addDir' || event === 'unlinkDir') &&
            (this.watched.has(path) || this.watched.has(dirname(path))))) this.schedule()
    }).on('error', () => { /* Periodic reconciliation covers watcher failures. */ })
    this.interval = setInterval(() => this.reconcile(), 5000)
    this.reconcile()
  }

  // Relative plugin configuration is resolved at each Pi launch, never against Electron's cwd.
  addWorkingDirectory(cwd: string): void {
    if (this.stopped || !this.configuredRoot || isAbsolute(this.configuredRoot)) return
    const root = resolve(cwd, this.configuredRoot)
    if (!this.configuredRoots.has(root)) {
      this.configuredRoots.add(root)
      this.schedule()
    }
  }

  list(): SubagentRunDto[] {
    const now = Date.now()
    const result: SubagentRunDto[] = []
    for (const { snapshot } of this.runs.values()) {
      if (!snapshot) continue
      const { startedAt, endedAt, status } = snapshot
      const end = status === 'running' ? now : endedAt
      result.push({ ...snapshot, steps: snapshot.steps.map((step) => ({ ...step })),
        elapsedMs: startedAt !== null && end !== null && end >= startedAt ? end - startedAt : null })
    }
    return result.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.runKey.localeCompare(b.runKey))
  }

  getRunDir(runKey: string): RunDirectory | undefined {
    const run = this.runs.get(runKey)
    return run?.snapshot ? run.directory : undefined
  }

  private owner(sessionId: string | null): string | null {
    return sessionId === null ? null : this.ptyManager.ptyForSession(sessionId)
  }

  recomputeAttribution(): void {
    for (const run of this.runs.values()) {
      const snapshot = run.snapshot
      if (!snapshot) continue
      const ptyId = this.owner(snapshot.sessionId)
      if (ptyId !== snapshot.ptyId) {
        run.snapshot = { ...snapshot, ptyId }
        this.dirty = true
      }
    }
    this.publish()
  }

  onChange(listener: (runs: SubagentRunDto[]) => void): () => void {
    this.events.on('changed', listener)
    return () => { this.events.off('changed', listener) }
  }

  private publish(): void {
    if (this.stopped || !this.dirty || this.scanning) return
    this.dirty = false
    this.events.emit('changed', this.list())
  }

  private schedule(): void {
    if (this.stopped || this.scheduled) return
    this.scheduled = setTimeout(() => { this.scheduled = undefined; this.reconcile() }, 50)
  }

  private reconcile(): void {
    if (this.stopped) return
    if (this.scanning) { this.again = true; return }
    this.scanning = this.scan().catch(() => console.warn('Subagent reconciliation failed.')).finally(() => {
      this.scanning = undefined
      this.publish()
      if (this.again) { this.again = false; this.schedule() }
    })
  }

  private async scan(): Promise<void> {
    const scopes = new Map<string, ReadRoot>()
    try {
      const temp = await registerReadRoot(tmpdir())
      for (const entry of await temp.readDirectory('.')) {
        if (entry.isDirectory() && entry.name.startsWith('pi-subagents-')) {
          scopes.set(join(temp.root, entry.name, RUNS_DIR), temp)
        }
      }
    } catch { /* Retry discovery even if the system temp directory is temporarily unavailable. */ }
    for (const root of this.configuredRoots) {
      const boundary = await registerReadRoot(root).catch(() => undefined)
      if (!boundary) continue
      const path = join(boundary.root, RUNS_DIR)
      if (!scopes.has(path)) scopes.set(path, boundary)
    }

    const enumerated = new Set<string>()
    const seen = new Set<string>()
    for (const [path, boundary] of scopes) {
      if (this.stopped) return
      const dirs = await boundary.readDirectory(path).catch(() => undefined)
      if (!dirs || this.stopped) continue
      enumerated.add(path)
      if (!this.watched.has(path)) {
        this.watched.add(path)
        this.watcher.add(path) // Literal, boundary-checked directory; no glob.
      }
      for (const dir of dirs) {
        if (this.stopped) return
        if (!dir.isDirectory()) continue
        const runPath = join(path, dir.name)
        const key = makeKey('run', runPath)
        seen.add(key)
        let run = this.runs.get(key)
        if (!run || run.directory.boundary.root !== boundary.root) {
          clearTimeout(run?.retry)
          this.runs.set(key, run = { directory: { path: runPath, boundary }, snapshot: run?.snapshot })
        } else if (!run.reading) {
          // Use this reconciliation's anchor, even if the temp scope was recreated.
          run.directory = { path: runPath, boundary }
        }
        await this.readStatus(key, run, 0)
      }
    }

    for (const path of this.watched) {
      if (!enumerated.has(path)) { this.watcher.unwatch(path); this.watched.delete(path) }
    }
    for (const [key, run] of this.runs) {
      if (this.stopped) return
      if (seen.has(key)) continue
      const { path, boundary } = run.directory
      const gone = enumerated.has(dirname(path)) || await boundary.statPath(path)
        .then((stats) => !stats.isDirectory(), isMissing)
      if (gone && !this.stopped) {
        clearTimeout(run.retry)
        this.runs.delete(key)
        if (run.snapshot) this.dirty = true
      }
    }
  }

  private readStatus(key: string, run: Run, attempt: number): Promise<void> {
    if (run.reading) return run.reading
    const { path, boundary } = run.directory
    const current = () => !this.stopped && this.runs.get(key) === run
    return run.reading = boundary.readFile(join(path, STATUS_FILE), MAX_STATUS_BYTES).then((contents) => {
      if (!current()) return
      const snapshot = normalize(JSON.parse(contents.toString('utf8')), key, basename(path))
      if (!snapshot) throw new Error('Invalid subagent status')
      clearTimeout(run.retry)
      run.retry = undefined
      snapshot.ptyId = this.owner(snapshot.sessionId)
      if (JSON.stringify(snapshot) !== JSON.stringify(run.snapshot)) {
        run.snapshot = snapshot
        this.dirty = true
      }
    }).catch((error: unknown) => {
      if (!current() || run.retry || (isMissing(error) && !run.snapshot)) return
      const ms = RETRY_DELAYS[attempt]
      if (ms === undefined) return
      run.retry = setTimeout(() => {
        run.retry = undefined
        if (current()) void this.readStatus(key, run, attempt + 1)
      }, ms)
    }).finally(() => { run.reading = undefined; this.publish() })
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.stopped = true
    clearInterval(this.interval)
    clearTimeout(this.scheduled)
    const reads = [...this.runs.values()].map((run) => { clearTimeout(run.retry); return run.reading })
    this.runs.clear()
    this.events.removeAllListeners()
    return this.disposal = Promise.allSettled([this.watcher.close(), this.scanning, ...reads]).then(() => {})
  }
}

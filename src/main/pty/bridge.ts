import { chmod, mkdtemp, readdir, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { watch, type FSWatcher } from 'chokidar'
import type { PiBridgeSnapshotV1 } from '../../shared/protocol'
import { isAbsolutePath, registerReadRoot, type ReadRoot } from '../fs-boundary'

const bridgeEvents = new Set(['session_start', 'session_switch', 'before_agent_start', 'agent_start', 'agent_end', 'agent_settled'])

function validate(value: unknown, id: string): PiBridgeSnapshotV1 | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const s = value as Record<string, unknown>
  if (s.version !== 1 || s.ptyId !== id || typeof s.seq !== 'number' || !Number.isSafeInteger(s.seq) || s.seq <= 0 ||
      typeof s.event !== 'string' || !bridgeEvents.has(s.event) || !isAbsolutePath(s.cwd) ||
      (s.sessionFile !== null && !isAbsolutePath(s.sessionFile)) ||
      (s.sessionId !== null && (typeof s.sessionId !== 'string' || !s.sessionId.length ||
        s.sessionId.length > 256 || s.sessionId.includes('\0'))) ||
      (s.turnStatus !== 'idle' && s.turnStatus !== 'running' && s.turnStatus !== 'failed')) return
  return s as unknown as PiBridgeSnapshotV1
}

interface Signal {
  id: string
  lastSeq: number
  reading: boolean
  again: boolean
}

export class PtyBridge {
  private readonly signals = new Map<string, Signal>()
  private readonly watcher: FSWatcher
  private readonly timer: NodeJS.Timeout
  private disposal?: Promise<void>

  static async create(onSnapshot: (snapshot: PiBridgeSnapshotV1) => void): Promise<PtyBridge> {
    const directory = await mkdtemp(join(tmpdir(), 'pi-workbench-'))
    try {
      await chmod(directory, 0o700)
      return new PtyBridge(await registerReadRoot(directory), onSnapshot)
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  private constructor(private readonly boundary: ReadRoot, private readonly onSnapshot: (snapshot: PiBridgeSnapshotV1) => void) {
    this.watcher = watch(boundary.root, { depth: 0, followSymlinks: false, ignoreInitial: true })
    this.watcher.on('all', (_event, path) => { void this.read(path) })
      .on('ready', () => this.reconcile()).on('error', () => { /* Reconciliation covers watcher errors. */ })
    this.timer = setInterval(() => this.reconcile(), 750)
  }

  allocate(id: string): string {
    if (this.disposal) throw new Error('Pi bridge is closed')
    const path = this.pathFor(id)
    this.signals.set(path, { id, lastSeq: 0, reading: false, again: false })
    return path
  }

  private pathFor(id: string): string { return join(this.boundary.root, `${id}.json`) }

  private reconcile(): void { for (const path of this.signals.keys()) void this.read(path) }

  private async read(path: string): Promise<void> {
    const signal = this.signals.get(path)
    if (!signal) return
    if (signal.reading) { signal.again = true; return }
    signal.reading = true
    try {
      const buffer = await this.boundary.readFile(path, 64 * 1024)
      const snapshot = validate(JSON.parse(buffer.toString('utf8')), signal.id)
      if (snapshot && this.signals.get(path) === signal && snapshot.seq > signal.lastSeq) {
        signal.lastSeq = snapshot.seq
        this.onSnapshot(snapshot)
      }
    } catch { /* Missing, replaced or partial: keep the last valid seq and retry. */ }
    finally {
      signal.reading = false
      if (signal.again) { signal.again = false; void this.read(path) }
    }
  }

  forget(id: string): void { this.signals.delete(this.pathFor(id)) }

  async cleanup(id: string): Promise<void> {
    this.forget(id)
    // A killed publisher might have left its pre-rename temporary file behind.
    const entries = await this.boundary.readDirectory('.').catch(() => [])
    const name = `${id}.json`
    await Promise.all(entries.filter((entry) => entry.name === name ||
      (entry.name.startsWith(`${name}.`) && entry.name.endsWith('.tmp')))
      .map((entry) => unlink(join(this.boundary.root, entry.name)).catch(() => {})))
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    clearInterval(this.timer)
    this.signals.clear()
    return this.disposal = this.watcher.close().finally(async () => {
      // Check the original private directory is still in place before removing it.
      if (await this.boundary.resolvePath('.').catch(() => null)) {
        await rm(this.boundary.root, { recursive: true, force: true })
      }
    })
  }
}

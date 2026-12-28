import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import type { HistoryPage, HistoryRequest, SessionListRequest, SessionListResult, SessionSearchRequest, SessionSearchResult } from '../../shared/protocol'
import type { ResolvedProject, ResolvedSession, WorkerRequest, WorkerResponse } from './messages'

type Request = WorkerRequest extends infer T ? T extends WorkerRequest ? Omit<T, 'requestId'> : never : never
interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class SessionsClient {
  private readonly worker: Worker
  private readonly events = new EventEmitter<{ changed: [] }>()
  private readonly pending = new Map<number, Pending>()
  private nextId = 0
  private failed = false
  private disposing?: Promise<void>

  constructor(sessionsRoot: string, databasePath: string, workerUrl: URL) {
    this.worker = new Worker(workerUrl, { workerData: { sessionsRoot, databasePath } })
    this.worker.on('message', (message: WorkerResponse) => {
      if (message.type === 'changed') {
        if (!this.disposing) this.events.emit('changed')
        return
      }
      const pending = this.pending.get(message.requestId)
      if (!pending) return
      this.pending.delete(message.requestId)
      clearTimeout(pending.timer)
      if (message.type === 'result') pending.resolve(message.value)
      else pending.reject(new Error(message.message))
    })
    const onStop = () => {
      if (this.failed) return
      this.failed = true
      this.rejectPending()
      if (!this.disposing) console.error('Session index worker stopped.')
    }
    this.worker.on('error', onStop).on('exit', onStop)
  }

  private rejectPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('Session index is unavailable'))
    }
    this.pending.clear()
  }

  private request<T>(request: Request, timeout = 10_000): Promise<T> {
    if (this.failed || (this.disposing && request.type !== 'shutdown')) {
      return Promise.reject(new Error('Session index is unavailable'))
    }
    const requestId = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('Session index request timed out'))
      }, timeout)
      this.pending.set(requestId, { resolve: (value) => resolve(value as T), reject, timer })
      try {
        this.worker.postMessage({ ...request, requestId } satisfies WorkerRequest)
      } catch {
        this.pending.delete(requestId)
        clearTimeout(timer)
        reject(new Error('Could not send session index request'))
      }
    })
  }

  list(request: SessionListRequest): Promise<SessionListResult> { return this.request({ type: 'list', request }) }
  history(request: HistoryRequest): Promise<HistoryPage> { return this.request({ type: 'history', request }) }
  search(request: SessionSearchRequest): Promise<SessionSearchResult> { return this.request({ type: 'search', request }) }
  resolveSession(key: string): Promise<ResolvedSession | null> { return this.request({ type: 'resolveSession', key }) }
  resolveProject(key: string): Promise<ResolvedProject | null> { return this.request({ type: 'resolveProject', key }) }

  onChanged(listener: () => void): () => void {
    this.events.on('changed', listener)
    return () => { this.events.off('changed', listener) }
  }

  dispose(): Promise<void> {
    if (this.disposing) return this.disposing
    this.events.removeAllListeners()
    this.rejectPending()
    return this.disposing = this.request({ type: 'shutdown' }, 3000)
      .catch(() => undefined).then(async () => { await this.worker.terminate() })
  }
}

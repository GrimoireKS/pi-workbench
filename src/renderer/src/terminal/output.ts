import type { WorkbenchApi, PtyOutput } from '../../../shared/protocol'

type WriteOutput = (data: PtyOutput) => Promise<void>
const views = new Map<string, WriteOutput>()
const pending = new Map<string, { data: PtyOutput; done: () => void }>()

// Main allows one unacknowledged batch per PTY. Hold that batch until its view
// mounts, then acknowledge only after xterm has parsed it (including hidden tabs).
export function connectPtyOutput(pty: WorkbenchApi['pty']): () => void {
  const unsubscribe = pty.onOutput((data) => {
    const { ptyId } = data
    const write = views.get(ptyId)
    if (write) return write(data)
    return new Promise<void>((done) => { pending.set(ptyId, { data, done }) })
  })
  return () => {
    unsubscribe()
    for (const batch of pending.values()) batch.done()
    pending.clear()
  }
}

export function attachPtyOutput(ptyId: string, write: WriteOutput): () => void {
  views.set(ptyId, write)
  const batch = pending.get(ptyId)
  if (batch) {
    pending.delete(ptyId)
    void write(batch.data).then(batch.done, batch.done)
  }
  return () => { views.delete(ptyId) }
}

export function forgetPtyOutput(ptyId: string): void {
  const batch = pending.get(ptyId)
  pending.delete(ptyId)
  batch?.done()
}

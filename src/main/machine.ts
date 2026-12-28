import { app } from 'electron'
import { Worker } from 'node:worker_threads'
import type { MachineSnapshot } from '../shared/protocol'
import type { PtyManager } from './pty/manager'

// Keep system probes (including platform-specific child processes) off Electron's event loop.
export function createSampler(pty: PtyManager) {
  let worker: Worker | undefined
  let idle: NodeJS.Timeout | undefined
  let pending: Promise<MachineSnapshot> | undefined
  function dispose() {
    clearTimeout(idle)
    if (worker) void worker.terminate()
    worker = undefined
  }
  function sample() {
    if (pending) return pending
    clearTimeout(idle)
    if (!worker) {
      worker = new Worker(new URL('./metrics.js', import.meta.url))
      worker.on('error', dispose)
    }
    const current = worker
    const metrics = app.getAppMetrics()
    pending = new Promise<MachineSnapshot>((resolve, reject) => {
      const timeout = setTimeout(dispose, 8000)
      function finish(data?: MachineSnapshot) {
        clearTimeout(timeout)
        current.off('message', finish)
        current.off('exit', failed)
        if (current === worker) idle = setTimeout(dispose, 10000)
        if (data) resolve(data)
        else reject(new Error('System metrics unavailable'))
      }
      function failed() {
        if (current === worker) worker = undefined
        finish()
      }
      current.once('exit', failed)
      current.once('message', finish)
      current.postMessage({
        processes: pty.processes(),
        appMemory: metrics.reduce((sum, m) => sum + m.memory.workingSetSize * 1024, 0),
        appCPU: metrics.reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0),
      })
    }).finally(() => { pending = undefined })
    return pending
  }
  return { sample, dispose }
}

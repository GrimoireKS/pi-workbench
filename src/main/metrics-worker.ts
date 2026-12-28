import { setTimeout, clearTimeout } from 'node:timers'
import { parentPort } from 'node:worker_threads'
import { cpus, freemem, totalmem, networkInterfaces } from 'node:os'
import si from 'systeminformation'
import type { MachineSnapshot } from '../shared/protocol'

type Request = Pick<MachineSnapshot, 'appCPU' | 'appMemory' | 'processes'>

function network() {
  // Some restricted hosts disallow interface enumeration. The provider otherwise
  // throws asynchronously outside its Promise, killing the sampling worker.
  try { networkInterfaces(); return bounded(si.networkStats('*')) } catch { return undefined }
}

async function bounded<T>(task: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([task, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 4000) })])
  } catch { return undefined } finally { clearTimeout(timer) }
}

let lastStorage = 0
let disks: MachineSnapshot['disks'] = []
async function sample({ processes: tracked, appCPU, appMemory }: Request): Promise<MachineSnapshot> {
  const [load, mem, storage, net, gpu, procs] = await Promise.all([
    bounded(si.currentLoad()), bounded(si.mem()), Date.now() - lastStorage > 30000 ? bounded(si.fsSize()) : undefined,
    network(), bounded(si.graphics()), tracked.length ? bounded(si.processes()) : undefined,
  ])
  if (storage) {
    lastStorage = Date.now()
    disks = storage.filter(d => d.size > 0).map(({ mount, size, used }) => ({ mount, size, used }))
  }
  const speed = (k: 'rx_sec' | 'tx_sec') => net?.reduce((sum, nic) => sum + Math.max(0, nic[k] ?? 0), 0) ?? -1
  return {
    cpu: cpus()[0]?.model ?? 'CPU', load: load?.currentLoad ?? -1, total: totalmem(),
    used: totalmem() - (mem?.available ?? freemem()), disks, rx: speed('rx_sec'), tx: speed('tx_sec'),
    cards: gpu?.controllers.map(c => ({
      model: c.model, load: c.utilizationGpu, used: c.memoryUsed, total: c.memoryTotal ?? c.vram ?? undefined, temperature: c.temperatureGpu,
    })) ?? [],
    appCPU, appMemory,
    processes: tracked.map(p => {
      const proc = procs?.list.find(row => row.pid === p.pid)
      return { ...p, cpu: proc?.cpu, memory: proc ? proc.memRss * 1024 : undefined }
    }),
  }
}

parentPort?.on('message', async (request: Request) => {
  try { parentPort?.postMessage(await sample(request)) }
  catch { parentPort?.postMessage(null) }
})

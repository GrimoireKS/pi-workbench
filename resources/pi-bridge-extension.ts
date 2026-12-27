import { randomUUID } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PiBridgeSnapshotV1, TurnStatus } from '../src/shared/protocol'

// Structural types keep the injected file independent of the user's Pi package/version.
interface PiContext {
  cwd: string
  sessionManager: {
    getSessionId(): string | null | undefined
    getSessionFile(): string | null | undefined
  }
}

type BridgeEvent = PiBridgeSnapshotV1['event']
type StopReason = 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'
interface EventPayloads {
  session_start: { reason?: string }
  session_switch: unknown
  before_agent_start: unknown
  agent_start: unknown
  agent_end: { messages: readonly { role: string; stopReason?: StopReason }[] }
  agent_settled: { aborted?: boolean; outcome?: 'completed' | 'aborted' | 'error' }
}
interface PiExtensionApi {
  on<E extends BridgeEvent>(event: E, handler: (event: EventPayloads[E], ctx: PiContext) => Promise<void>): void
}

interface Publisher {
  pending: Promise<void>
  seq: number
}

// Pi can reload the extension module or create a new extension runtime after a switch.
// Keep both the queue and sequence in its PTY process, not in the extension factory.
const publisherKey = Symbol.for('pi-workbench.bridge.publishers.v1')
const processScope: typeof globalThis & { [publisherKey]?: Map<string, Publisher> } = globalThis

export default function piBridgeExtension(pi: PiExtensionApi): void {
  const { PI_WORKBENCH_PTY_ID: id, PI_WORKBENCH_SIGNAL_FILE: target } = process.env
  if (!id || !target || !isAbsolute(target)) return
  const publishers = processScope[publisherKey] ??= new Map()
  const key = JSON.stringify([id, target])
  const publisher = publishers.get(key) ?? { pending: Promise.resolve(), seq: 0 }
  publishers.set(key, publisher)

  let lastStopReason: StopReason | undefined

  const publish = (event: BridgeEvent, ctx: PiContext, turnStatus: TurnStatus): Promise<void> => {
    // Capture the binding now, in case it changes before this write reaches the queue head.
    const snapshot: PiBridgeSnapshotV1 = {
      version: 1,
      ptyId: id,
      seq: ++publisher.seq,
      event,
      sessionId: ctx.sessionManager.getSessionId() ?? null,
      sessionFile: ctx.sessionManager.getSessionFile() ?? null,
      cwd: ctx.cwd,
      turnStatus,
    }
    const written = publisher.pending.then(async () => {
      const temporary = `${target}.${randomUUID()}.tmp`
      const file = await open(temporary, 'wx', 0o600)
      try {
        try {
          await file.writeFile(JSON.stringify(snapshot))
        } finally {
          await file.close()
        }
        await rename(temporary, target)
      } catch (error) {
        await unlink(temporary).catch(() => {})
        throw error
      }
    })
    // Pi reports handler errors; a failed write must not poison subsequent writes.
    publisher.pending = written.catch(() => {})
    return written
  }

  function bind(event: 'session_start' | 'session_switch', ctx: PiContext) {
    lastStopReason = undefined
    return publish(event, ctx, 'idle')
  }

  pi.on('session_start', (event, ctx) => {
    const switched = event.reason === 'new' || event.reason === 'resume' || event.reason === 'fork'
    return bind(switched ? 'session_switch' : 'session_start', ctx)
  })
  pi.on('session_switch', (_event, ctx) => bind('session_switch', ctx))
  pi.on('before_agent_start', (_event, ctx) => {
    lastStopReason = undefined
    return publish('before_agent_start', ctx, 'running')
  })
  pi.on('agent_start', (_event, ctx) => {
    lastStopReason = undefined // A retry or queued continuation can start a new loop.
    return publish('agent_start', ctx, 'running')
  })
  pi.on('agent_end', (event, ctx) => {
    // Pi supplies only the current loop's newly produced messages here, not session history.
    lastStopReason = event.messages.findLast((message) =>
      message.role === 'assistant' && message.stopReason !== undefined,
    )?.stopReason
    return publish('agent_end', ctx, 'running')
  })
  pi.on('agent_settled', (event, ctx) => {
    const failed = !event.aborted && (event.outcome === undefined
      ? lastStopReason === 'error'
      : event.outcome === 'error')
    lastStopReason = undefined
    return publish('agent_settled', ctx, failed ? 'failed' : 'idle')
  })
}

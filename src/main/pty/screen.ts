import headless from '@xterm/headless'
import serialize from '@xterm/addon-serialize'
import type { PtyOutput } from '../../shared/protocol'

export interface PtyOutputBatch extends PtyOutput { seq: number }
type Size = { cols: number; rows: number }
const HIGH = 256 * 1024
const BATCH = 32 * 1024

// The parser owns backpressure. The UI is a replaceable consumer with one outstanding
// message and a bounded delta queue. A reconnect invalidates even an unacked snapshot.
export class TerminalScreen {
  private readonly term = new headless.Terminal({ cols: 80, rows: 24, scrollback: 2000, allowProposedApi: true })
  private readonly serializer = new serialize.SerializeAddon()
  private queue: (string | Size)[] = []
  private parsing = false
  private pending = 0
  private paused = false
  private connected = false
  private disposed = false
  private sequence = 0
  private flight?: number
  private needSnapshot = false
  private delta = ''

  constructor(private readonly ptyId: string, private readonly hooks: {
    output(batch: PtyOutputBatch): void
    throttle(paused: boolean): void
    reply(data: string): void
    drained(): void
  }) {
    // The serializer uses the shared xterm buffer API, not DOM methods.
    this.term.loadAddon(this.serializer as unknown as import('@xterm/headless').ITerminalAddon)
    this.term.onData(data => { if (!this.connected || this.needSnapshot) hooks.reply(data) })
  }

  get idle(): boolean {
    return !this.parsing && !this.queue.length && !this.flight && !this.delta && !this.needSnapshot
  }

  connect(ready: boolean): void {
    if (this.disposed) return
    this.connected = ready
    this.flight = undefined
    this.delta = ''
    this.needSnapshot = true
    if (ready) this.pump()
  }

  write(data: string): void {
    if (this.disposed || !data) return
    this.pending += data.length
    if (!this.paused && this.pending >= HIGH) {
      this.paused = true
      this.hooks.throttle(true)
    }
    this.queue.push(data)
    this.parse()
  }

  resize(cols: number, rows: number): void {
    if (this.disposed) return
    if (typeof this.queue.at(-1) === 'object') this.queue.pop()
    this.queue.push({ cols, rows })
    this.parse()
  }

  private parse(): void {
    if (this.disposed || this.parsing) return
    while (this.queue.length && typeof this.queue[0] !== 'string') {
      const size = this.queue.shift() as Size
      this.term.resize(size.cols, size.rows)
    }
    if (!this.queue.length) { this.pump(); return }
    let data = ''
    while (typeof this.queue[0] === 'string' && data.length < BATCH) data += this.queue.shift()
    this.parsing = true
    this.term.write(data, () => {
      if (this.disposed) return
      this.parsing = false
      this.pending -= data.length
      if (this.paused && this.pending <= HIGH / 2) {
        this.paused = false
        this.hooks.throttle(false)
      }
      if (this.connected && !this.needSnapshot) {
        if (this.delta.length + data.length > HIGH) {
          this.delta = ''
          this.needSnapshot = true
        } else this.delta += data
      }
      this.pump()
      this.parse()
    })
  }

  private pump(): void {
    if (!this.connected || this.disposed || this.flight) return
    if (this.needSnapshot && this.parsing) return
    if (!this.needSnapshot && !this.delta) {
      if (this.idle) this.hooks.drained()
      return
    }
    // Serialize synchronously between parser writes. All later output belongs to
    // the next sequence, even when the renderer takes a long time to draw.
    const snapshot = this.needSnapshot ? { cols: this.term.cols, rows: this.term.rows } : undefined
    const data = snapshot ? this.serializer.serialize() : this.delta
    this.delta = ''
    this.needSnapshot = false
    this.flight = ++this.sequence
    this.hooks.output({ ptyId: this.ptyId, seq: this.flight, data, snapshot })
  }

  acknowledge(seq: number): void {
    if (seq !== this.flight) return
    this.flight = undefined
    this.pump()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.queue = []
    this.delta = ''
    this.term.dispose()
  }
}

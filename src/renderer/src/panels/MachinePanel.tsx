import { useEffect, useState } from 'react'
import type { MachineSnapshot } from '../../../shared/protocol'

function bytes(n?: number) {
  if (n == null || n < 0) return '—'
  const i = Math.min(4, Math.floor(Math.log2(Math.max(n, 1)) / 10))
  return (n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
function percent(n?: number) { return n == null || n < 0 ? '—' : n.toFixed(1) + '%' }

function Meter({ title, value, detail, history }: { title: string; value?: number; detail: string; history?: number[] }) {
  return <section className="space-y-1 rounded-lg border border-line bg-card p-3">
    <div className="flex justify-between gap-2"><strong className="wrap-anywhere">{title}</strong><span>{percent(value)}</span></div>
    <p className="text-muted">{detail}</p>
    {history ? <svg viewBox="0 0 300 50" preserveAspectRatio="none" className="h-12 w-full text-accent">
      <polyline fill="none" stroke="currentColor" strokeWidth="2" points={history.map((v, i) => `${300 - (history.length - 1 - i) * 10},${49 - v * 0.48}`).join(' ')} />
    </svg> : value != null && value >= 0 && <div className="h-1 overflow-hidden rounded bg-raised">
      <div className="h-full bg-accent" style={{ width: Math.min(100, value) + '%' }} />
    </div>}
  </section>
}

export function MachinePanel() {
  const [samples, set] = useState<MachineSnapshot[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let stopped = false, busy = false
    async function refresh() {
      if (document.hidden || busy) return
      busy = true
      try {
        const next = await window.workbench.machine()
        if (!stopped) { set(values => [...values.slice(-29), next]); setFailed(false) }
      } catch { if (!stopped) setFailed(true) } finally { busy = false }
    }
    void refresh()
    const timer = setInterval(refresh, 2000)
    return () => { stopped = true; clearInterval(timer) }
  }, [])
  const s = samples.at(-1)
  if (!s) return <p className="p-3 text-xs">{failed ? '读取失败，正在重试…' : '正在采集本机状态…'}</p>
  const memory = (v: MachineSnapshot) => v.used / v.total * 100
  return <div className="h-full space-y-2 overflow-auto p-2 text-xs leading-5 tabular-nums" aria-label="机器状态">
    <Meter title="CPU" detail={s.cpu} value={s.load} history={samples.map(v => v.load)} />
    <Meter title="内存" detail={`${bytes(s.used)} / ${bytes(s.total)}`} value={memory(s)} history={samples.map(memory)} />
    {s.cards.map((c, i) => <Meter key={i} title={`GPU · ${c.model}`} value={c.load}
      detail={`显存 ${bytes((c.used ?? -1) * 1048576)} / ${bytes((c.total ?? -1) * 1048576)} · ${c.temperature ?? '—'} °C`} />)}
    {!s.cards.length && <p>GPU · 暂无数据</p>}
    {s.disks.map(d => <Meter key={d.mount} title={`磁盘 · ${d.mount}`} value={100 * d.used / d.size}
      detail={`可用 ${bytes(d.size - d.used)} / ${bytes(d.size)}`} />)}
    {!s.disks.length && <p>磁盘 · 暂无数据</p>}
    <p>网络　↓ {bytes(s.rx)}/s　↑ {bytes(s.tx)}/s</p>
    <p>Workbench　{percent(s.appCPU)} · {bytes(s.appMemory)}</p>
    {s.processes.map(p => <p key={p.pid}>{p.name} #{p.pid}　{percent(p.cpu)} · {bytes(p.memory)}</p>)}
    <p className="text-muted">{failed ? '数据更新失败，正在重试' : '每 2 秒采样 · — 表示系统未提供数据'}</p>
  </div>
}

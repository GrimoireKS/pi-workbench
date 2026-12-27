import { useEffect, useState } from 'react'
import type { SubagentLogTailResult, SubagentRunDto } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'

const runStatus = {
  queued: ['排队中', '[--badge-color:var(--wb-warning)]'],
  running: ['运行中', '[--badge-color:var(--wb-info)]'],
  completed: ['已完成', '[--badge-color:var(--wb-success)]'],
  failed: ['失败', '[--badge-color:var(--wb-danger)]'],
  cancelled: ['已取消', ''],
  paused: ['已暂停', '[--badge-color:var(--wb-warning)]'],
  partial: ['部分完成', '[--badge-color:var(--wb-violet)]'],
  unknown: ['未知', ''],
} as const

function elapsed(run: SubagentRunDto, now: number): string {
  const ms = run.status === 'running' ? (run.startedAt === null ? null : now - run.startedAt) : run.elapsedMs
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const tail = seconds % 60
  return hours ? `${hours}时 ${minutes}分 ${tail}秒` : minutes ? `${minutes}分 ${tail}秒` : `${tail}秒`
}

type LogState = SubagentLogTailResult | 'loading' | 'error'

function StepLog({ runKey, stepIndex }: { runKey: string; stepIndex: number }) {
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<LogState>('loading')
  useEffect(() => {
    let active = true
    void window.workbench.subagents.tail({ runKey, stepIndex }).then(
      (tail) => { if (active) setResult(tail) },
      () => { if (active) setResult('error') },
    )
    return () => { active = false }
  }, [runKey, stepIndex, version])
  const log = typeof result === 'object' && result.available ? result : null
  return (
    <div className="mb-1 rounded border border-line bg-stage p-2">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[10px] text-muted">{log?.truncated ? '仅显示尾部，前文已截断' : '日志尾部'}</span>
        <button type="button" className="quiet-button shrink-0 px-1.5 py-0.5 text-[10px]" disabled={result === 'loading'}
          onClick={() => { setResult('loading'); setVersion((v) => v + 1) }}>刷新</button>
      </div>
      {log?.text ? <pre tabIndex={0} className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-ink">{log.text}</pre>
        : <p role="status" className="text-[11px] text-muted">{result === 'loading' ? '正在读取…' : result === 'error' ? '读取失败，请刷新。' : '暂无输出。'}</p>}
    </div>
  )
}

function RunCard({ run, now }: { run: SubagentRunDto; now: number }) {
  const [openStep, setOpenStep] = useState<number | null>(null)
  const [label, color] = runStatus[run.status]
  return (
    <li className="rounded-lg border border-line bg-card px-2.5 py-2">
      <div className="flex items-center gap-2">
        <h4 className="min-w-0 flex-1 truncate text-xs font-medium text-ink" title={run.name}>{run.name}</h4>
        <span className={`status-badge ${color}`}>{label}</span>
      </div>
      <p className="mt-1 text-[10px] text-muted">耗时 <span className="ml-0.5 font-mono tabular-nums">{elapsed(run, now)}</span></p>
      {run.steps.length > 0 ? (
        <ol className="mt-2 border-t border-line pt-1">
          {run.steps.map(({ stepIndex, name }) => {
            const expanded = openStep === stepIndex
            const id = `step-${run.runKey}-${stepIndex}`
            return (
              <li key={stepIndex}>
                <button type="button" aria-expanded={expanded} aria-controls={expanded ? id : undefined} title={name}
                  onClick={() => setOpenStep(expanded ? null : stepIndex)}
                  className="flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-1 text-left text-[11px] text-ink hover:bg-raised">
                  <span aria-hidden="true" className={`shrink-0 text-muted ${expanded ? 'rotate-90' : ''}`}>▸</span>
                  <span className="shrink-0 font-mono text-muted">{stepIndex + 1}.</span>
                  <span className="truncate">{name}</span>
                </button>
                {expanded && <div id={id}><StepLog runKey={run.runKey} stepIndex={stepIndex} /></div>}
              </li>
            )
          })}
        </ol>
      ) : <p className="mt-1.5 text-[10px] text-muted">暂无步骤</p>}
    </li>
  )
}

function RunGroup({ title, runs, empty, now }: { title: string; runs: SubagentRunDto[]; empty: string; now: number }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold text-ink">
        {title}<span className="font-mono font-normal text-muted">{runs.length}</span>
      </h3>
      {runs.length ? <ul className="space-y-1.5">{runs.map((run) => <RunCard key={run.runKey} run={run} now={now} />)}</ul>
        : <p className="rounded border border-dashed border-line px-2.5 py-2 text-[11px] text-muted">{empty}</p>}
    </section>
  )
}

export function SubagentsPanel() {
  const runs = useWorkbench((s) => s.subagents)
  const tabs = useWorkbench((s) => s.tabs)
  const activePtyId = useWorkbench((s) => s.activePtyId)
  const activeCwd = tabs.find((t) => t.ptyId === activePtyId)?.cwd ?? null
  const [showOtherProjects, setShowOtherProjects] = useState(false)

  const current = runs.filter((run) => run.ptyId !== null && run.ptyId === activePtyId)
  const sameProject = activeCwd
    ? runs.filter((run) => run.ptyId === null && run.cwd === activeCwd)
    : []
  const other = runs.filter((run) =>
    run.ptyId === null && (!activeCwd || run.cwd !== activeCwd),
  )

  const visibleRuns = showOtherProjects ? [...current, ...sameProject, ...other] : [...current, ...sameProject]
  const ticking = visibleRuns.some((run) => run.status === 'running' && run.startedAt !== null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])

  return (
    <div className="flex h-full min-w-0 flex-col bg-observer">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
        <RunGroup title="当前会话任务" runs={current} empty={activePtyId ? '当前会话暂无任务。' : '尚未打开终端。'} now={now} />
        {sameProject.length > 0 && (
          <RunGroup title="当前项目其他任务" runs={sameProject} empty="" now={now} />
        )}
        {other.length > 0 && (
          <section className="border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setShowOtherProjects((v) => !v)}
              className="flex w-full items-center justify-between rounded px-1 py-1 text-[11px] font-medium text-muted hover:bg-raised hover:text-ink"
            >
              <span className="flex items-center gap-1.5">
                <span aria-hidden="true" className={showOtherProjects ? 'rotate-90' : ''}>▸</span>
                其他项目 / 全局任务
              </span>
              <span className="font-mono text-[10px]">{other.length}</span>
            </button>
            {showOtherProjects && (
              <ul className="mt-2 space-y-1.5">
                {other.map((run) => <RunCard key={run.runKey} run={run} now={now} />)}
              </ul>
            )}
          </section>
        )}
      </div>
      <p className="shrink-0 border-t border-line px-3 py-2 text-[10px] leading-relaxed text-muted">
        此处仅供查看。如需介入或停止，请在 TUI 中使用 <code className="text-ink">/subagents-fleet</code>。
      </p>
    </div>
  )
}

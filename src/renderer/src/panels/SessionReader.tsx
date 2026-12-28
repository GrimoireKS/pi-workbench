import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { HistoryPage, SessionMeta } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { MarkdownPreview } from './FilePreviewView'

const names: Record<string, string> = {
  user: '你', assistant: 'Pi', toolResult: '工具', bashExecution: '命令', compaction: '压缩摘要', branch_summary: '分支摘要',
}

export function SessionReader({ session }: { session: SessionMeta }) {
  const owner = useWorkbench(s => s.sessionOwners.get(session.sessionId))
  const canResume = useWorkbench(s => owner || (s.status?.piAvailable && s.status.bridgeAvailable && session.cwdExists))
  const [revision, refresh] = useState(0)
  const [page, setPage] = useState(-1)
  const [branch, setBranch] = useState('')
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<HistoryPage>()
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({
    count: result?.items.length ?? 0, getScrollElement: () => scroll.current, estimateSize: () => 170, overscan: 4,
  })
  useEffect(() => {
    if (!owner) return
    return window.workbench.sessions.onChange(() => refresh(v => v + 1))
  }, [owner])
  useEffect(() => {
    let stale = false
    setLoading(true)
    const timer = setTimeout(() => {
      void window.workbench.sessions.history({ sessionKey: session.sessionKey, page, branch, query }).then(data => {
        if (stale) return
        setResult(data)
        setError(false)
        setLoading(false)
      }, () => { if (!stale) { setError(true); setLoading(false) } })
    }, query ? 250 : 50)
    return () => { stale = true; clearTimeout(timer) }
  }, [session.sessionKey, page, branch, query, revision])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
    list.measure()
  }, [page, query, branch, list])
  useEffect(() => {
    if (page === -1 && result?.items.length) list.scrollToIndex(result.items.length - 1, { align: 'end' })
  }, [list, page, result?.page, result?.total])
  const at = result?.page ?? 0
  const pages = result?.pages ?? 1
  return <section aria-label="会话浏览" className="flex h-full flex-col text-xs" aria-busy={loading}>
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
      <span className="min-w-0 flex-1 truncate font-semibold" title={session.cwd}>{session.title || session.summary || '历史会话'}</span>
      <span className="text-muted">只读 · {result?.total ?? '…'} 条</span>
      <button className="quiet-button px-2 py-1" onClick={() => refresh(v => v + 1)}>刷新</button>
      <button className="primary-button" disabled={!canResume} title={!canResume ? '请检查 Pi 和项目目录' : session.cwd}
        onClick={() => void useWorkbench.getState().openSession(session)}>{owner ? '返回终端' : '恢复会话'}</button>
      <div className="flex w-full flex-wrap items-center gap-1">
        <input type="search" maxLength={200} placeholder="搜索此分支…" aria-label="搜索此分支" className="h-7 min-w-20 flex-1 rounded border border-line bg-raised px-2"
          value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
        {result && result.branches.length > 1 && <select className="max-w-36 rounded bg-raised p-1" aria-label="会话分支"
          value={branch} onChange={e => { setBranch(e.target.value); setPage(-1) }}>
          <option value="">最新分支</option>
          {result.branches.map((b, i) => <option key={b.id} value={b.id}>{i + 1} · {b.label}</option>)}
        </select>}
        <button className="quiet-button p-1" disabled={!at} onClick={() => setPage(0)}>最早</button>
        <button className="quiet-button p-1" disabled={!at} onClick={() => setPage(at - 1)}>上一页</button>
        <span className="text-muted">{at + 1} / {pages}</span>
        <button className="quiet-button p-1" disabled={at + 1 >= pages} onClick={() => setPage(at + 1)}>下一页</button>
        <button className="quiet-button p-1" onClick={() => { setPage(-1); if (at + 1 === pages && result?.items.length) list.scrollToIndex(result.items.length - 1) }}>最新</button>
      </div>
    </div>
    {error && <p role="alert" className="p-3 text-danger">无法读取会话文件，请刷新重试。</p>}
    {!!result?.skipped && <p className="p-2 text-warning">已跳过 {result.skipped} 条过大或损坏的记录。</p>}
    {!error && !loading && !result?.total && <p className="p-4 text-muted">{query ? '没有匹配的消息' : '此分支暂无消息'}</p>}
    <div ref={scroll} className="min-h-0 flex-1 overflow-auto">
      <div className="relative" style={{ height: list.getTotalSize() }}>
        {result && list.getVirtualItems().map(v => {
          const m = result.items[v.index]
          return <div key={v.key} data-index={v.index} ref={list.measureElement}
            className="absolute top-0 w-full px-4 pt-3" style={{ transform: `translateY(${v.start}px)` }}>
            <div className={`rounded-lg border border-line ${m.role === 'user' ? 'bg-selected' : 'bg-surface'}`}>
              <header className="flex flex-wrap items-center gap-2 px-4 py-2 text-muted">
                <strong className="text-ink">{names[m.role] ?? m.role}</strong>
                {m.model} {m.tokens > 0 && `· ${m.tokens.toLocaleString()} tokens`}
                <time className="ml-auto">{m.time && new Date(m.time).toLocaleString()}</time>
              </header>
              {m.text && <MarkdownPreview content={m.text} />}
              {m.details.map((d, i) => <details key={i} className="border-t border-line px-4 py-2">
                <summary className="cursor-pointer wrap-anywhere text-muted">{d.title}</summary>
                <pre className="max-h-96 overflow-auto py-2 whitespace-pre-wrap wrap-anywhere">{d.body}</pre>
              </details>)}
            </div>
          </div>
        })}
      </div>
    </div>
  </section>
}

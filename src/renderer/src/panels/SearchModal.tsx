import { useRemembered } from '../layout'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SearchScope, SearchTimeRange, SessionSearchHit, SessionSearchResult } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { dateTooltip, Icon, relativeTime, shortPath } from './presentation'

const scopes = [['all', '全部'], ['title', '标题'], ['body', '正文']] as const
const timeRanges = [['all', '全部'], ['today', '今天'], ['7d', '7天'], ['30d', '30天']] as const
const matchLabels = { title: '标题', cwd: '路径', user: '用户提问', assistant: '助手回复' } as const

type SearchState = { kind: 'pending' } | { kind: 'error' } | { kind: 'ready'; result: SessionSearchResult }

function highlightedSnippet({ snippet, highlights }: SessionSearchHit): ReactNode {
  // The worker emits ordered UTF-16 ranges; merge overlapping matches so no text is repeated.
  const ranges: [number, number][] = []
  for (const [start, end] of highlights) {
    const last = ranges.at(-1)
    if (last && start < last[1]) last[1] = Math.max(last[1], end)
    else ranges.push([start, end])
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    parts.push(snippet.slice(cursor, start), <mark key={start}>{snippet.slice(start, end)}</mark>)
    cursor = end
  }
  parts.push(snippet.slice(cursor))
  return parts
}

export function SearchModal() {
  const groups = useWorkbench((s) => s.projects)
  const { openSession, setSearchOpen } = useWorkbench.getState()
  const [query, setQuery] = useRemembered('SearchModal.query', '')
  const [scope, setScope] = useRemembered<SearchScope>('SearchModal.scope', 'all')
  const [timeRange, setTimeRange] = useRemembered<SearchTimeRange>('SearchModal.timeRange', 'all')
  const [project, setProject] = useRemembered('SearchModal.project', '')
  const projectKey = groups.some((group) => group.projectKey === project) ? project : undefined
  const [search, setSearch] = useState<SearchState>({ kind: 'pending' })
  const [selected, setSelected] = useState(-1)
  const requestId = useRef(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedRef = useRef<HTMLLIElement>(null)
  const id = useId()
  const close = () => setSearchOpen(false)

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    inputRef.current?.focus()
    return () => dialog.close()
  }, [])

  useLayoutEffect(() => {
    const request = ++requestId.current
    setSearch({ kind: 'pending' })
    setSelected(-1)
    const timer = window.setTimeout(async () => {
      try {
        const result = await window.workbench.sessions.search({ query, scope, projectKey, timeRange, limit: 40 })
        if (request !== requestId.current) return
        setSearch({ kind: 'ready', result })
        setSelected(result.hits.findIndex((hit) => hit.session.cwdExists))
      } catch {
        if (request === requestId.current) setSearch({ kind: 'error' })
      }
    }, 120)
    return () => {
      ++requestId.current
      window.clearTimeout(timer)
    }
  }, [query, scope, projectKey, timeRange])

  useLayoutEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected, search])

  const hits = search.kind === 'ready' ? search.result.hits : []
  const now = Date.now()
  const optionId = (index: number) => `${id}-hit-${index}`

  function openHit(hit: SessionSearchHit | undefined) {
    if (!hit?.session.cwdExists) return
    close()
    void openSession(hit.session)
  }

  function handleSearchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      openHit(hits[selected])
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    for (let next = selected + step; next >= 0 && next < hits.length; next += step) {
      if (!hits[next].session.cwdExists) continue
      setSelected(next)
      break
    }
  }

  return (
    <dialog ref={dialogRef} aria-labelledby={`${id}-title`} className="search-modal app-no-drag"
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <h2 id={`${id}-title`} className="sr-only">全文搜索</h2>
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
        <Icon name="search" className="size-5 text-accent" />
        <input ref={inputRef} role="combobox" aria-label="全文搜索" aria-autocomplete="list"
          aria-expanded={hits.length > 0} aria-controls={hits.length ? `${id}-results` : undefined}
          aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
          placeholder="搜索会话标题、路径或消息正文…" maxLength={200} value={query}
          onChange={(event) => setQuery(event.target.value)} onKeyDown={handleSearchKeys}
          className="min-w-0 flex-1 bg-transparent py-1 text-base outline-none placeholder:text-muted" />
        <button type="button" aria-label="关闭全文搜索" title="关闭（Esc）" className="quiet-button size-7 shrink-0" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface/60 px-4 py-2.5">
        <div role="group" aria-label="搜索范围" className="flex items-center gap-1">
          <span className="pr-0.5 text-[11px] text-muted">范围</span>
          {scopes.map(([value, label]) => <button key={value} type="button" className="search-pill"
            aria-pressed={scope === value} onClick={() => { setScope(value); inputRef.current?.focus() }}>{label}</button>)}
        </div>
        <div role="group" aria-label="时间范围" className="flex items-center gap-1">
          <span className="pr-0.5 text-[11px] text-muted">时间</span>
          {timeRanges.map(([value, label]) => <button key={value} type="button" className="search-pill"
            aria-pressed={timeRange === value} onClick={() => { setTimeRange(value); inputRef.current?.focus() }}>{label}</button>)}
        </div>
        <select aria-label="项目" value={projectKey ?? ''} onChange={(event) => { setProject(event.target.value); inputRef.current?.focus() }}
          className="ml-auto max-w-40 truncate rounded-md border border-line bg-card py-1 pr-1 pl-2 text-xs text-ink">
          <option value="">全部项目</option>
          {groups.map((group) => <option key={group.projectKey} value={group.projectKey} title={group.cwd}>{shortPath(group.cwd)}</option>)}
        </select>
      </div>

      <div aria-busy={search.kind === 'pending'} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {hits.length > 0 ? (
          <ul id={`${id}-results`} role="listbox" aria-label="搜索结果" className="space-y-1">
            {hits.map((hit, index) => {
              const { session } = hit
              const timestamp = hit.matchTimestamp ?? session.mtime
              const title = session.title || session.summary || '无标题会话'
              return (
                <li key={session.sessionKey} id={optionId(index)} role="option" aria-selected={index === selected}
                  aria-disabled={!session.cwdExists} ref={index === selected ? selectedRef : undefined}
                  className="search-result" onClick={() => openHit(hit)}>
                  <div className="flex min-w-0 items-center gap-2">
                    <span title={session.cwd} className="max-w-32 shrink-0 truncate rounded-md border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium text-muted">
                      {shortPath(session.cwd)}
                    </span>
                    <span title={title} className="min-w-0 flex-1 truncate font-medium">{title}</span>
                    <span title={dateTooltip(timestamp)} className="shrink-0 text-[11px] text-muted tabular-nums">{relativeTime(timestamp, now)}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <span className="status-badge [--badge-color:var(--wb-info)]">{matchLabels[hit.matchField]}</span>
                    {!hit.isActiveBranch && <span className="status-badge [--badge-color:var(--wb-violet)]">历史分支</span>}
                    {!session.cwdExists && <span className="status-badge">目录缺失</span>}
                  </div>
                  {hit.snippet && <p className="mt-1.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted">{highlightedSnippet(hit)}</p>}
                </li>
              )
            })}
          </ul>
        ) : (
          <p role="status" className={`px-3 py-9 text-center text-sm ${search.kind === 'error' ? 'text-danger' : 'text-muted'}`}>
            {search.kind === 'pending' ? '正在搜索…' : search.kind === 'error' ? '搜索失败，请修改关键词或筛选条件后重试。' : '没有匹配的会话。'}
          </p>
        )}
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-surface/60 px-4 py-2 text-[11px] text-muted">
        <span role="status">
          {search.kind === 'ready' && `${search.result.query ? '匹配' : '最近会话：'}${search.result.total} 条${search.result.total > hits.length ? `，显示前 ${hits.length} 条` : ''}`}
        </span>
        <span aria-hidden="true" className="flex items-center gap-1.5 whitespace-nowrap">
          <kbd className="search-key">↑ ↓</kbd>选择 <kbd className="search-key">↵</kbd>打开 <kbd className="search-key">Esc</kbd>关闭
        </span>
      </footer>
    </dialog>
  )
}

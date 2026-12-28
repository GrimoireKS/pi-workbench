import { projectOrders, sessionOrders, type ProjectOrder, type SessionOrder } from '../../../shared/sorting'
import { recall, remember } from '../layout'
import { useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../stores/workbench'
import { dateTooltip, Icon, relativeTime, shortPath, StatusDot } from './presentation'

export function Sidebar() {
  const status = useWorkbench((s) => s.status)
  const filter = useWorkbench((s) => s.filter)
  const groups = useWorkbench((s) => s.groups)
  const tabs = useWorkbench((s) => s.tabs)
  const activePtyId = useWorkbench((s) => s.activePtyId)
  const sessionOwners = useWorkbench((s) => s.sessionOwners)
  const loading = useWorkbench((s) => s.loadingSessions)
  const nextCursor = useWorkbench((s) => s.nextCursor)
  const order = useWorkbench(s => s.order)
  const { setOrder, setFilter, refreshSessions, loadMoreSessions, openSession, openNew, openNewFromDialog } = useWorkbench.getState()
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(recall<string[]>('collapsed', [])))
  useEffect(() => remember('collapsed', [...collapsed]), [collapsed])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const byId = useMemo(() => new Map(tabs.map((tab) => [tab.ptyId, tab])), [tabs])
  const byKey = useMemo(() => {
    const result = new Map<string, (typeof tabs)[number]>()
    for (const tab of tabs) if (tab.sessionKey && !result.has(tab.sessionKey)) result.set(tab.sessionKey, tab)
    return result
  }, [tabs])
  const canLaunch = status?.piAvailable && status.bridgeAvailable

  return (
    <aside className="flex h-full min-w-0 flex-col bg-surface" aria-labelledby="projects-heading">
      <header className="titlebar app-drag pr-2.5 pl-10">
        <h1 className="truncate text-[13px] font-semibold tracking-tight">Pi Workbench</h1>
      </header>
      <div className="shrink-0 px-3 pt-3 pb-2">
        <button type="button" className="primary-button w-full" disabled={!canLaunch}
          aria-describedby="new-session-hint" onClick={() => void openNewFromDialog()}>
          <Icon name="plus" />新建会话
        </button>
        <p id="new-session-hint" className="mt-1.5 mb-3 text-center text-[11px] text-muted">可选择任意文件夹作为工作目录</p>
        <div className="flex items-center gap-1.5">
          <div className="app-no-drag flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-raised px-2 text-muted focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20">
            <Icon name="search" className="size-3.5" />
            <input aria-label="按标题或路径搜索会话"
              placeholder="搜索标题或路径…" value={filter} maxLength={512}
              onChange={(e) => { setCollapsed(new Set()); setFilter(e.target.value) }}
              className="h-full min-w-0 flex-1 text-xs text-ink outline-none placeholder:text-muted" />
          </div>
          <button type="button" aria-label="刷新会话列表" title="刷新会话列表" className="quiet-button size-8 shrink-0"
            onClick={refreshSessions}>
            <Icon name="refresh" />
          </button>
        </div>
        {status && (!status.piAvailable || !status.bridgeAvailable) && (
          <p role="status" className="mt-2 rounded-lg border border-warning/20 bg-warning/8 px-2 py-1.5 text-xs leading-relaxed text-warning">
            {!status.piAvailable ? '未找到 pi。请检查安装和登录 Shell 的 PATH；仍可浏览历史会话。' : '桥接扩展不可读，暂时无法启动终端。'}
          </p>
        )}
        <h2 id="projects-heading" className="mt-4 px-1 text-[11px] font-semibold tracking-wide text-muted">项目与会话</h2>
        <div className="mt-1.5 grid gap-1 px-1 text-[11px] text-muted">
          <label className="flex items-center gap-2">项目
            <select aria-label="项目排序" className="min-w-0 flex-1 rounded-md bg-raised px-1.5 py-1 text-ink"
              value={order.project} onChange={e => setOrder({ ...order, project: e.target.value as ProjectOrder })}>
              {Object.entries(projectOrders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">会话
            <select aria-label="会话排序" className="min-w-0 flex-1 rounded-md bg-raised px-1.5 py-1 text-ink"
              value={order.session} onChange={e => setOrder({ ...order, session: e.target.value as SessionOrder })}>
              {Object.entries(sessionOrders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-0.5 pb-3">
        {!groups.length && <p className="px-2 py-3 text-xs text-muted">{loading ? '正在读取会话…' : filter.trim() ? '没有匹配的会话。' : '暂无历史会话。'}</p>}
        {groups.map((group) => {
          const expanded = !collapsed.has(group.projectKey)
          return (
            <section key={group.projectKey} className="mb-2.5 last:mb-0">
              <div className="flex min-w-0 items-center gap-1">
                <button type="button" aria-expanded={expanded} aria-controls={`group-${group.projectKey}`} title={group.cwd}
                  onClick={() => setCollapsed((current) => {
                    const next = new Set(current)
                    if (expanded) next.add(group.projectKey)
                    else next.delete(group.projectKey)
                    return next
                  })}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-left text-xs hover:bg-raised">
                  <Icon name="chevron" className={`size-3 text-muted transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`} />
                  <Icon name="folder" className="size-3.5 text-muted" />
                  <span className="truncate font-semibold">{shortPath(group.cwd)}</span>
                  <span aria-label={`${group.total} 条会话`} title={`已加载 ${group.sessions.length} / ${group.total}`} className="shrink-0 text-[10px] text-muted tabular-nums">{group.total}</span>
                  {!group.cwdExists && (
                    <span title="目录缺失，不可启动" className="status-badge [--badge-color:var(--wb-danger)]">目录缺失</span>
                  )}
                </button>
                {group.cwdExists && (
                  <button type="button" className="quiet-button project-new h-6 shrink-0 gap-0.5 px-1.5 text-[11px]" disabled={!canLaunch}
                    aria-label={`在 ${shortPath(group.cwd)} 新建会话`} onClick={() => void openNew(group)}>
                    <Icon name="plus" className="size-3" />新建
                  </button>
                )}
              </div>
              <ul id={`group-${group.projectKey}`} hidden={!expanded} className="mt-0.5 ml-3 space-y-0.5 border-l border-line pl-2">
                {group.sessions.map((session) => {
                  const tab = byId.get(sessionOwners.get(session.sessionId) ?? '') ?? byKey.get(session.sessionKey)
                  const active = !!tab && tab.ptyId === activePtyId
                  const created = order.session === 'created' || order.session === 'oldest'
                  const time = created ? Date.parse(session.timestamp) : session.mtime
                  const title = session.title || session.summary || '无标题会话'
                  return (
                    <li key={session.sessionKey}>
                      <button type="button" aria-current={active ? 'true' : undefined} data-open={tab ? '' : undefined}
                        title={session.summary && session.summary !== title ? `${title}\n${session.summary}` : title}
                        disabled={!tab && (!session.cwdExists || !group.cwdExists || !canLaunch)}
                        onClick={() => void openSession(session)} className="session-row">
                        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                          {tab && <StatusDot status={tab.turnStatus} />}
                          <span className="truncate">{title}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight whitespace-nowrap text-muted tabular-nums">
                          <span title={dateTooltip(time)}>{relativeTime(time, now)}{created ? '创建' : '更新'}</span>
                          <span aria-hidden="true">·</span><span className="truncate">{session.messageCount} 条消息</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
        {nextCursor && <button type="button" className="quiet-button mx-auto mt-3 flex px-3 py-1.5 text-xs" disabled={loading}
          onClick={loadMoreSessions}>{loading ? '加载中…' : '加载更多会话'}</button>}
      </div>
    </aside>
  )
}

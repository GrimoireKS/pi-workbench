import { projectOrders, sessionOrders, type ProjectOrder, type SessionOrder } from '../../../shared/sorting'
import { useRemembered } from '../layout'
import { useEffect, useMemo, useState } from 'react'
import { useWorkbench } from '../stores/workbench'
import { dateTooltip, Icon, relativeTime, shortPath, StatusDot } from './presentation'

type BulkMode = 'expand' | 'collapse'
type BulkView = { mode: BulkMode; exceptions: string[] }

function toggle(keys: string[], key: string) {
  return keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]
}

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
  // Preserve the user's per-project choices while a bulk view is active.
  // New pages inherit the view, and individual overrides stay temporary.
  const [collapsed, setCollapsed] = useRemembered<string[]>('collapsed', [])
  const [bulk, setBulk] = useRemembered<BulkView | null>('project-bulk', null)
  const exceptions = useMemo(() => new Set(bulk?.exceptions ?? collapsed), [bulk, collapsed])
  const toggleProject = (key: string) => {
    if (bulk) setBulk({ ...bulk, exceptions: toggle(bulk.exceptions, key) })
    else setCollapsed(current => toggle(current, key))
  }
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
              onChange={(e) => { if (!bulk) setCollapsed([]); setFilter(e.target.value) }}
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
        <div className="mt-3 flex items-center gap-0.5 pl-1 text-[11px]">
          <h2 id="projects-heading" className="mr-auto font-semibold tracking-wide text-muted">项目与会话</h2>
          {(['expand', 'collapse'] as const).map(mode => {
            const restore = bulk?.mode === mode
            const label = mode === 'expand' ? '全部展开' : '全部收起'
            return (
              <button key={mode} type="button" disabled={!groups.length && !restore}
                className={`quiet-button h-6 w-[52px] shrink-0 ${restore ? 'bg-selected text-accent' : ''}`}
                title={restore ? '还原批量操作前的项目展开状态' : label}
                onClick={() => setBulk(restore ? null : { mode, exceptions: [] })}>
                {restore ? '还原' : label}
              </button>
            )
          })}
        </div>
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
          const expanded = bulk?.mode === 'collapse' ? exceptions.has(group.projectKey) : !exceptions.has(group.projectKey)
          return (
            <section key={group.projectKey} className="mb-2.5 last:mb-0">
              <div className="flex min-w-0 items-center gap-1">
                <button type="button" aria-expanded={expanded} aria-controls={`group-${group.projectKey}`} title={group.cwd}
                  onClick={() => toggleProject(group.projectKey)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-left text-xs hover:bg-raised">
                  <Icon name="chevron" className={`size-3 text-muted transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`} />
                  <Icon name="folder" className="size-3.5 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-semibold">{shortPath(group.cwd)}</span>
                      <span aria-label={`${group.total} 条会话`} title={`已加载 ${group.sessions.length} / ${group.total}`}
                        className="shrink-0 text-[10px] text-muted tabular-nums">{group.total}</span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted tabular-nums">
                      <time className="truncate" dateTime={new Date(group.latestMtime).toISOString()}
                        title={`项目最近更新 · ${dateTooltip(group.latestMtime)}`}>
                        {relativeTime(group.latestMtime, now)}更新
                      </time>
                      {!group.cwdExists && (
                        <span title="目录缺失，不可启动" className="status-badge [--badge-color:var(--wb-danger)]">目录缺失</span>
                      )}
                    </span>
                  </span>
                </button>
                {group.cwdExists && (
                  <button type="button" className="quiet-button project-new size-6 shrink-0" disabled={!canLaunch}
                    title={`在 ${group.cwd} 新建会话`} aria-label={`在 ${shortPath(group.cwd)} 新建会话`} onClick={() => void openNew(group)}>
                    <Icon name="plus" className="size-3.5" />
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

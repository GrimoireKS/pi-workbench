import { projectOrders, sessionOrders, type ProjectOrder, type SessionOrder } from '../../../shared/sorting'
import type { ProjectGroup, SessionMeta } from '../../../shared/protocol'
import { useRemembered } from '../layout'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWorkbench } from '../stores/workbench'
import { dateTooltip, Icon, relativeTime, shortPath, StatusDot } from './presentation'

export function Sidebar() {
  const status = useWorkbench((s) => s.status)
  const projectKey = useWorkbench(s => s.projectKey)
  const home = projectKey === null
  const projects = useWorkbench(s => s.projects)
  const project = projects.find(group => group.projectKey === projectKey)
  const [pathFilter, setPathFilter] = useRemembered('project-filter', '')
  const sessionFilter = useWorkbench(s => s.filter)
  const filter = home ? pathFilter : sessionFilter
  const list = useRef<HTMLDivElement>(null)
  const homeScroll = useRef(0)
  const back = useRef<HTMLButtonElement>(null)
  const lastFolder = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = home ? homeScroll.current : 0
    if (!home) back.current?.focus({ preventScroll: true })
    if (home && lastFolder.current) {
      document.getElementById(lastFolder.current)?.focus({ preventScroll: true })
      lastFolder.current = null
    }
  }, [home])
  const sessions = useWorkbench(s => s.sessions)
  const tabs = useWorkbench((s) => s.tabs)
  const activePtyId = useWorkbench((s) => s.activePtyId)
  const sessionOwners = useWorkbench((s) => s.sessionOwners)
  const loading = useWorkbench((s) => s.loadingSessions)
  const nextCursor = useWorkbench((s) => s.nextCursor)
  const order = useWorkbench(s => s.order)
  const { selectProject, setOrder, setFilter, refreshSessions, loadMoreSessions, openSession, openNew, openNewFromDialog } = useWorkbench.getState()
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

  const readingKey = useWorkbench(s => s.reading ? s.reader?.sessionKey : null)
  const { browse, openShell, setErrorBanner } = useWorkbench.getState()
  async function context(item: ProjectGroup | SessionMeta) {
    try {
      const choice = await window.workbench.menu({ key: 'sessionKey' in item ? item.sessionKey : item.projectKey })
      if (choice === 'shell') return void openShell(item.cwd)
      if ('sessionKey' in item) {
        if (choice === 'browse') browse(item, true)
        if (choice === 'resume') {
          if ((!item.cwdExists || !canLaunch) && !sessionOwners.has(item.sessionId)) setErrorBanner('请检查 Pi 安装及项目目录。')
          else void openSession(item)
        }
      } else if (choice === 'project') selectProject(item.projectKey)
      else if (choice === 'new') void openNew(item)
    } catch { setErrorBanner('无法打开所选目录或会话文件。') }
  }
  const newButton = (group: ProjectGroup) => group.cwdExists && (
    <button type="button" className="quiet-button project-new size-6 shrink-0" disabled={!canLaunch}
      title={`在 ${group.cwd} 新建会话`} aria-label={`在 ${shortPath(group.cwd)} 新建会话`} onClick={() => void openNew(group)}>
      <Icon name="plus" className="size-3.5" />
    </button>
  )
  const query = pathFilter.trim().toLowerCase()
  const visible = projects.filter(group => group.cwd.toLowerCase().includes(query))
  const searchLabel = home ? '按路径搜索项目' : '按标题或路径搜索会话'
  return (
    <aside className="flex h-full min-w-0 flex-col bg-surface" aria-labelledby="projects-heading">
      <header className="titlebar app-drag pr-2.5 pl-10">
        <h1 className="truncate text-[13px] font-semibold tracking-tight">Pi Workbench</h1>
      </header>
      <div className="shrink-0 px-3 pt-3 pb-2">
        {!home ? (
          <>
            <button ref={back} type="button" className="quiet-button mb-1 h-7 gap-1 pr-2 text-xs" onClick={() => selectProject(null)}>
              <Icon name="chevron" className="size-3.5 rotate-180" />返回全部项目
            </button>
            <div className="mb-2 flex items-center gap-1">
              <Icon name="folder" className="size-4 text-accent" />
              <h2 id="projects-heading" title={project?.cwd} className="line-clamp-3 min-w-0 flex-1 text-xs font-semibold wrap-anywhere">
                {project?.cwd ?? (loading ? '正在读取项目…' : '项目已不在索引中')}
              </h2>
              {project && newButton(project)}
            </div>
          </>
        ) : (
          <>
            <button type="button" className="primary-button w-full" disabled={!canLaunch}
              title="选择文件夹作为工作目录" onClick={() => void openNewFromDialog()}>
              <Icon name="plus" />新建会话
            </button>
            <h2 id="projects-heading" className="mt-3 mb-2 text-xs font-semibold">项目与会话</h2>
          </>
        )}
        <div className="flex items-center gap-1.5">
          <div className="app-no-drag flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-raised px-2 text-muted focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20">
            <Icon name="search" className="size-3.5" />
            <input aria-label={searchLabel}
              placeholder={home ? '搜索项目路径…' : '搜索标题或路径…'} value={filter} maxLength={512}
              onChange={event => (home ? setPathFilter : setFilter)(event.target.value)}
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
        <div className="mt-1.5 grid gap-1 px-1 text-[11px] text-muted">
          {home && <label className="flex items-center gap-2">项目
            <select aria-label="项目排序" className="min-w-0 flex-1 rounded-md bg-raised px-1.5 py-1 text-ink"
              value={order.project} onChange={e => setOrder({ ...order, project: e.target.value as ProjectOrder })}>
              {Object.entries(projectOrders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
          {!home && <label className="flex items-center gap-2">会话
            <select aria-label="会话排序" className="min-w-0 flex-1 rounded-md bg-raised px-1.5 py-1 text-ink"
              value={order.session} onChange={e => setOrder({ ...order, session: e.target.value as SessionOrder })}>
              {Object.entries(sessionOrders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
        </div>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-0.5 pb-3">
        {!(home ? visible.length : sessions.length) && <p className="px-2 py-3 text-xs text-muted">
          {loading ? '正在读取…' : filter.trim() ? '没有匹配的结果。' : home ? '暂无项目。' : '暂无历史会话。'}
        </p>}
        {home ? visible.map(group => (
          <div key={group.projectKey} className="mb-1 flex min-w-0 items-center gap-1">
            <button type="button" id={group.projectKey} onContextMenu={e => { e.preventDefault(); void context(group) }} title={group.cwd}
              onClick={event => {
                homeScroll.current = list.current?.scrollTop ?? 0
                lastFolder.current = event.currentTarget.id
                selectProject(group.projectKey)
              }}
              className="project-row flex min-w-0 flex-1 items-start gap-2 rounded-lg px-1.5 py-2 text-left text-xs hover:bg-raised">
              <Icon name="folder" className="mt-0.5 size-4 text-accent" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium wrap-anywhere">{group.cwd}</span>
                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted tabular-nums">
                  <time dateTime={new Date(group.latestMtime).toISOString()} title={dateTooltip(group.latestMtime)}>
                    最近会话 · {relativeTime(group.latestMtime, now)}
                  </time>
                  <span>{group.total} 条</span>
                  {!group.cwdExists && <span className="text-danger">目录缺失</span>}
                </span>
              </span>
            </button>
            {newButton(group)}
          </div>
        )) : <ul className="space-y-1">
          {sessions.map((session) => {
            const tab = byId.get(sessionOwners.get(session.sessionId) ?? '') ?? byKey.get(session.sessionKey)
            const active = readingKey ? readingKey === session.sessionKey : !!tab && tab.ptyId === activePtyId
            const created = order.session === 'created' || order.session === 'oldest'
            const time = created ? Date.parse(session.timestamp) : session.mtime
            const title = session.title || session.summary || '无标题会话'
            return (
              <li key={session.sessionKey}>
                <button type="button" aria-current={active ? 'true' : undefined} data-open={tab ? '' : undefined}
                  title={session.summary && session.summary !== title ? `${title}\n${session.summary}` : title}
                  onContextMenu={e => { e.preventDefault(); void context(session) }}
                  onClick={() => browse(session)} onDoubleClick={() => void openSession(session)} className="session-row">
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
        </ul>}
        {nextCursor && <button type="button" className="quiet-button mx-auto mt-3 flex px-3 py-1.5 text-xs" disabled={loading}
          onClick={loadMoreSessions}>{loading ? '加载中…' : '加载更多会话'}</button>}
      </div>
    </aside>
  )
}

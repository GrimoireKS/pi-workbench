import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useWorkbench } from '../stores/workbench'
import { SessionReader } from './SessionReader'
import { TerminalView } from '../terminal/TerminalView'
import { Icon, shortPath, StatusDot } from './presentation'

function tabTarget(event: KeyboardEvent<HTMLButtonElement>, index: number, count: number) {
  const next = event.key === 'ArrowLeft' ? (index + count - 1) % count
    : event.key === 'ArrowRight' ? (index + 1) % count
      : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null
  if (next !== null) event.preventDefault()
  return next
}

export function TerminalStage({ toggleRightPanel, notice }: { toggleRightPanel(): void; notice?: ReactNode }) {
  const canLaunch = useWorkbench((s) => !!(s.status?.piAvailable && s.status.bridgeAvailable))
  const tabs = useWorkbench((s) => s.tabs).filter(tab => !tab.shell)
  const reader = useWorkbench(s => s.reader)
  const reading = useWorkbench(s => s.reading) && !!reader
  const activePtyId = useWorkbench((s) => reading ? null : s.activePtyId)
  const exitNotice = tabs.find((tab) => tab.ptyId === activePtyId)?.exitNotice
  const focusRequest = useWorkbench((s) => s.focusRequest)
  const titles = useWorkbench((s) => s.sessionTitles)
  const launchLabels = useWorkbench((s) => s.launchLabels)
  const rightPanelOpen = useWorkbench((s) => s.rightPanelOpen)
  const { setActiveTab, closeTab, openNewFromDialog } = useWorkbench.getState()
  const selectedTab = useRef<HTMLDivElement>(null)
  useEffect(() => {
    selectedTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activePtyId])

  return (
    <main aria-label="Pi 工作区" className="flex h-full min-w-0 flex-col bg-stage">
      <header className="titlebar app-drag h-10 justify-between gap-2 px-2">
        {reader && <div className="app-no-drag flex min-w-0 max-w-[45%] items-center rounded-md text-xs" data-reading={reading}>
          <button className="truncate px-2 py-1.5" aria-pressed={reading} onClick={() => useWorkbench.getState().browse(reader, true)}>
            浏览 · {reader.title || reader.summary || '会话'}
          </button>
          <button className="quiet-button size-6 shrink-0" aria-label="关闭浏览" onClick={() => useWorkbench.setState({ reader: null, reading: false, directory: null })}>
            <Icon name="close" />
          </button>
        </div>}
        {tabs.length > 0 ? (
          <div role="tablist" aria-label="终端标签页"
            className="terminal-tabs app-no-drag flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain p-1">
            {tabs.map((tab, index) => {
              const active = tab.ptyId === activePtyId
              const launch = launchLabels.get(tab.ptyId)
              const cwd = tab.cwd ?? launch?.cwd
              const title = (tab.sessionKey && titles.get(tab.sessionKey)) || launch?.title ||
                (cwd ? shortPath(cwd) : 'Pi 终端')
              return (
                <div key={tab.ptyId} ref={active ? selectedTab : undefined} role="presentation"
                  className="terminal-tab" data-active={active ? '' : undefined}>
                  <button type="button" id={`tab-${tab.ptyId}`} role="tab" aria-controls={`terminal-${tab.ptyId}`}
                    aria-selected={active} tabIndex={active ? 0 : -1} title={cwd ? `${title}\n${cwd}` : title}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-l-lg pl-2.5 pr-1 text-left text-xs"
                    onClick={() => setActiveTab(tab.ptyId)} onKeyDown={(event) => {
                      const next = tabTarget(event, index, tabs.length)
                      if (next === null) return
                      const { ptyId } = tabs[next]
                      document.getElementById(`tab-${ptyId}`)?.focus()
                      setActiveTab(ptyId)
                    }}>
                    <StatusDot status={tab.turnStatus} />
                    <span className="truncate">{tab.exitNotice && '[已退出] '}{title}</span>
                  </button>
                  <button type="button" aria-label={`关闭 ${title}`} title="关闭终端标签页"
                    onClick={() => void closeTab(tab.ptyId)} className="quiet-button mr-1 size-6 shrink-0">
                    <Icon name="close" className="size-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
        ) : !reader && <span className="px-1 text-xs font-medium text-muted">终端</span>}
        <button type="button" aria-controls="right-inspector" aria-expanded={rightPanelOpen} onClick={toggleRightPanel}
          title={rightPanelOpen ? '收起右栏' : '展开右栏'}
          className={`quiet-button app-no-drag h-7 shrink-0 gap-1.5 px-2 text-[11px] ${rightPanelOpen ? 'bg-raised text-ink' : ''}`}>
          <Icon name="panel" className="size-3.5" />右栏
        </button>
      </header>
      {notice}
      {exitNotice && <div role="status" className="bg-raised px-3 py-2 text-xs text-ink">
        {exitNotice}　终端输出已保留，可关闭此标签页或从左侧重新打开会话。
      </div>}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {reading && <SessionReader key={reader.sessionKey} session={reader} />}
        {!reading && tabs.length === 0 && (
          <div className="terminal-empty absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
            <div className="mb-4 grid size-12 place-items-center rounded-xl border border-line bg-card text-accent shadow-(--wb-shadow)">
              <Icon name="terminal" className="size-6" />
            </div>
            <h2 className="text-sm font-semibold text-ink">打开一个 Pi 会话</h2>
            <p className="mt-2 text-xs leading-relaxed text-muted">选择任意文件夹作为工作目录，或从左栏打开历史会话。</p>
            <button type="button" className="primary-button mt-4" disabled={!canLaunch} onClick={() => void openNewFromDialog()}>
              <Icon name="plus" />选择文件夹新建会话
            </button>
          </div>
        )}
        {/* Inactive views stay mounted so their PTY output and scrollback are preserved. */}
        {tabs.map(({ ptyId }) => <TerminalView key={ptyId} ptyId={ptyId} isActive={ptyId === activePtyId}
          focusRequest={ptyId === activePtyId ? focusRequest : 0} />)}
      </div>
    </main>
  )
}

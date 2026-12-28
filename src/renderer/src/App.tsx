import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels'
import type { WorkbenchApi } from '../../shared/protocol'
import { recall, remember } from './layout'
import { ActivityBar } from './panels/ActivityBar'
import { ExplorerPanel } from './panels/ExplorerPanel'
import { RightInspector } from './panels/RightInspector'
import { SearchModal } from './panels/SearchModal'
import { SettingsModal } from './panels/SettingsModal'
import { Sidebar } from './panels/Sidebar'
import { TerminalStage } from './panels/TerminalStage'
import { Icon } from './panels/presentation'
import { useWorkbench } from './stores/workbench'

declare global {
  interface Window {
    workbench: WorkbenchApi
  }
}

export function App() {
  const theme = useWorkbench((s) => s.theme)
  const errorBanner = useWorkbench((s) => s.errorBanner)
  const searchOpen = useWorkbench((s) => s.searchOpen)
  const settingsOpen = useWorkbench((s) => s.settingsOpen)
  const leftView = useWorkbench((s) => s.leftView)
  const activeFilePath = useWorkbench((s) => s.activeFilePath)
  const filePreviewRequest = useWorkbench((s) => s.filePreviewRequest)
  const { initialize, setRightPanelOpen, setErrorBanner, setSearchOpen } = useWorkbench.getState()
  const rightPanelRef = usePanelRef()
  const reveal = useWorkbench(s => s.reveal)
  useEffect(() => {
    const panel = rightPanelRef.current
    if (reveal && panel?.isCollapsed()) panel.expand()
  }, [reveal, rightPanelRef])
  const hadPreview = useRef(!!activeFilePath)
  const layout = useRef(recall<Record<string, number> | undefined>('panels', undefined))

  useLayoutEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => initialize(), [initialize])
  useEffect(() => {
    function openSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || settingsOpen) return
      const key = event.key.toLowerCase()
      const quickOpen = key === 'k' && !event.shiftKey && (event.metaKey || event.ctrlKey)
      const forceOpen = key === 'f' && event.metaKey && event.shiftKey && !event.ctrlKey
      // Capture the forced shortcut before xterm handles it; otherwise leave Pi's binding intact.
      if (!forceOpen && (!quickOpen || document.activeElement?.closest('.terminal-shell'))) return
      event.preventDefault()
      event.stopPropagation()
      setSearchOpen(true)
    }
    window.addEventListener('keydown', openSearch, true)
    return () => window.removeEventListener('keydown', openSearch, true)
  }, [setSearchOpen, settingsOpen])

  useEffect(() => {
    const firstPreview = !hadPreview.current
    hadPreview.current = activeFilePath !== null
    if (!activeFilePath || (!filePreviewRequest && layout.current)) return
    const panel = rightPanelRef.current
    if (!panel) return
    if (panel.isCollapsed()) panel.expand()
    // Give the two inner panes room without resizing on every file switch.
    if (firstPreview && panel.getSize().asPercentage < 46) panel.resize('46%')
  }, [activeFilePath, filePreviewRequest, rightPanelRef])

  const toggleRightPanel = useCallback(() => {
    const panel = rightPanelRef.current
    if (panel?.isCollapsed()) panel.expand()
    else panel?.collapse()
  }, [rightPanelRef])

  const notice = errorBanner && (
    <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-danger/20 bg-danger/8 px-3 py-1.5 text-xs text-danger">
      <Icon name="alert" />
      <span className="min-w-0 flex-1">{errorBanner}</span>
      <button type="button" className="quiet-button shrink-0 px-2 py-1" onClick={() => setErrorBanner(null)}>
        关闭
      </button>
    </div>
  )

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-stage text-ink antialiased">
      <ActivityBar />
      <Group defaultLayout={layout.current} onLayoutChanged={value => remember('panels', value)} orientation="horizontal" className="min-w-0 flex-1 overflow-hidden">
        <Panel id="left" defaultSize="19%" minSize="208px" maxSize="36%">
          <div id="sidebar-sessions" className="h-full" hidden={leftView !== 'sessions'}><Sidebar /></div>
          <div id="sidebar-explorer" className="h-full" hidden={leftView !== 'explorer'}>
            <ExplorerPanel visible={leftView === 'explorer'} />
          </div>
        </Panel>
        <Separator className="workbench-separator app-no-drag" />
        <Panel id="center" defaultSize="55%" minSize="20%">
          <TerminalStage toggleRightPanel={toggleRightPanel} notice={notice} />
        </Panel>
        <Separator className="workbench-separator app-no-drag" />
        <Panel
          id="right" panelRef={rightPanelRef}
          defaultSize="26%"
          minSize={activeFilePath ? '328px' : '192px'}
          maxSize="65%"
          collapsible
          collapsedSize="0%"
          onResize={(size) => setRightPanelOpen(size.asPercentage > 0)}
        >
          <RightInspector />
        </Panel>
      </Group>
      {searchOpen && <SearchModal />}
      {settingsOpen && <SettingsModal />}
    </div>
  )
}

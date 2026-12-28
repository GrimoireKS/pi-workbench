import { MachinePanel } from './MachinePanel'
import { BrowserPanel } from './BrowserPanel'
import { ShellPanel } from './ShellPanel'
import { recall, remember } from '../layout'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels'
import { useWorkbench, type FileTab, type RightTab } from '../stores/workbench'
import { FilePreviewView } from './FilePreviewView'
import { ProjectFilesPanel } from './ProjectFilesPanel'
import { SubagentsPanel } from './SubagentsPanel'
import { Icon } from './presentation'

const tabs = [['files', '文件'], ['subagents', '子代理'], ['browser', '浏览器'], ['machine', '状态']] as const
const fileTabId = (path: string) => `file-tab-${encodeURIComponent(path)}`

function PreviewPane({ files, activeFile, contextOpen, toggleContext }: {
  files: FileTab[]; activeFile: FileTab; contextOpen: boolean; toggleContext(): void
}) {
  const { setActiveFileTab, closeFileTab, closeAllFileTabs } = useWorkbench.getState()
  const selectedTab = useRef<HTMLDivElement>(null)
  const contextLabel = contextOpen ? '收起项目文件' : '展开项目文件'
  useEffect(() => {
    selectedTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeFile.path])

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowLeft' ? (index + files.length - 1) % files.length
      : event.key === 'ArrowRight' ? (index + 1) % files.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? files.length - 1 : null
    if (next === null) return
    event.preventDefault()
    const { path } = files[next]
    setActiveFileTab(path)
    document.getElementById(fileTabId(path))?.focus()
  }

  return (
    <section aria-label="文件预览" className="@container flex h-full min-w-0 flex-col">
      <header className="titlebar h-10 justify-between gap-1 px-1">
        <div role="tablist" aria-label="文件预览标签页"
          className="terminal-tabs flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain p-1">
          {files.map(({ path, name }, index) => {
            const active = path === activeFile.path
            return (
              <div key={path} ref={active ? selectedTab : undefined} role="presentation"
                className="terminal-tab" data-active={active ? '' : undefined}>
                <button type="button" id={fileTabId(path)} role="tab" aria-controls={active ? 'file-preview' : undefined}
                  aria-selected={active} tabIndex={active ? 0 : -1} title={path}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l-lg pl-2 pr-1 text-left text-xs"
                  onClick={() => setActiveFileTab(path)} onKeyDown={(event) => navigateTabs(event, index)}>
                  <Icon name="file" className="size-3.5 text-muted" />
                  <span className="truncate">{name}</span>
                </button>
                <button type="button" aria-label={`关闭 ${name}`} title="关闭文件标签页"
                  onClick={() => closeFileTab(path)} className="quiet-button mr-1 size-6 shrink-0">
                  <Icon name="close" className="size-3.5" />
                </button>
              </div>
            )
          })}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button type="button" className="quiet-button h-7 gap-1 px-1.5 text-[11px]"
            aria-label="关闭全部预览" title="关闭全部预览" onClick={closeAllFileTabs}>
            <Icon name="close" className="size-3.5" />
            <span className="hidden @min-[300px]:inline">关闭全部预览</span>
          </button>
          <button type="button" className="quiet-button size-7 aria-expanded:bg-raised aria-expanded:text-ink"
            aria-controls="inspector-context" aria-expanded={contextOpen} aria-label={contextLabel} title={contextLabel}
            onClick={toggleContext}>
            <Icon name="panel" className="size-3.5" />
          </button>
        </div>
      </header>
      <div id="file-preview" role="tabpanel" aria-labelledby={fileTabId(activeFile.path)} className="min-h-0 flex-1">
        <FilePreviewView key={activeFile.path} fileTab={activeFile} />
      </div>
    </section>
  )
}

export function RightInspector() {
  const activeTab = useWorkbench(s => s.rightTab)
  const shellOpen = useWorkbench(s => s.shellOpen)
  const open = useWorkbench(s => s.rightPanelOpen)
  const runningCount = useWorkbench(s => s.subagents.filter(run => run.status === 'running' &&
    (run.ptyId ? run.ptyId === s.activePtyId : run.cwd && run.cwd === s.tabs.find(t => t.ptyId === s.activePtyId)?.cwd)).length)
  const setRightTab = useWorkbench.getState().setRightTab
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, tab: RightTab) {
    const i = tabs.findIndex(t => t[0] === tab)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      event.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length :
        event.key === 'ArrowRight' ? (i + 1) % tabs.length : -1
    if (next < 0) return
    event.preventDefault()
    setRightTab(tabs[next][0])
    document.getElementById(`inspector-tab-${tabs[next][0]}`)?.focus()
  }
  const shellRef = usePanelRef()
  const height = useRef(recall('shell-height', 42))
  useEffect(() => {
    const panel = shellRef.current
    if (shellOpen) panel?.resize(`${height.current}%`)
    else panel?.collapse()
  }, [shellOpen, shellRef])
  return (
    <aside id="right-inspector" aria-label="项目侧栏" inert={!open} className="flex h-full min-w-0 flex-col bg-observer">
      <header className="titlebar app-drag h-10 px-1.5">
        <div role="tablist" aria-label="项目侧栏视图" className="flex min-w-0 flex-1 overflow-x-auto items-center gap-0.5">
          {tabs.map(([tab, label]) => (
            <button key={tab} type="button" id={`inspector-tab-${tab}`} role="tab" aria-controls={`inspector-${tab}`}
              aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1}
              className="quiet-button app-no-drag h-7 flex-auto gap-1 px-1 text-[11px] font-medium whitespace-nowrap aria-selected:border-accent/20 aria-selected:bg-selected aria-selected:text-ink"
              onClick={() => setRightTab(tab)} onKeyDown={(event) => navigateTabs(event, tab)}>
              {label}
              {tab === 'subagents' && runningCount > 0 && <span className={`status-badge font-mono tabular-nums ${runningCount > 0 ? '[--badge-color:var(--wb-accent)]' : ''}`}
                aria-label={`${runningCount} 个运行中子代理任务`} title={`${runningCount} 个运行中子代理任务`}>{runningCount}</span>}
            </button>
          ))}
        </div>
        <button className="quiet-button app-no-drag h-7 shrink-0 gap-1 px-1.5 text-[11px] aria-pressed:bg-selected aria-pressed:text-ink"
          aria-pressed={shellOpen} title="切换下方终端" onClick={() => useWorkbench.setState({ shellOpen: !shellOpen })}>
          <Icon name="terminal" className="size-3" />终端
        </button>
      </header>
      <Group orientation="vertical" id="tools" className="min-h-0 flex-1"
        onLayoutChanged={value => {
          const size = value['tools-shell']
          if (shellOpen && size > 0) { height.current = size; remember('shell-height', size) }
        }}>
        <Panel id="tools-top" minSize="112px">
          <div hidden={activeTab !== 'files'} className="h-full"><FileTools /></div>
          <div id="inspector-subagents" role="tabpanel" aria-labelledby="inspector-tab-subagents" className="h-full" hidden={activeTab !== 'subagents'}>
            <SubagentsPanel />
          </div>
          {activeTab === 'browser' && <div id="inspector-browser" className="h-full"><BrowserPanel /></div>}
          {activeTab === 'machine' && open && <div id="inspector-machine" className="h-full"><MachinePanel /></div>}
        </Panel>
        <Separator disabled={!shellOpen} className={shellOpen ? 'h-px w-full bg-line hover:bg-accent' : 'hidden'} />
        <Panel id="tools-shell" minSize="168px" collapsible collapsedSize="0%"
          defaultSize={shellOpen ? `${height.current}%` : '0%'} panelRef={shellRef}
          onResize={(size, _id, previous) => {
            if (shellOpen && previous && previous.asPercentage > 0 && size.asPercentage === 0) useWorkbench.setState({ shellOpen: false })
          }}>
          <div className="h-full" hidden={!shellOpen}><ShellPanel /></div>
        </Panel>
      </Group>
    </aside>
  )
}

function FileTools() {
  const fileTabs = useWorkbench((s) => s.fileTabs)
  const activeFilePath = useWorkbench((s) => s.activeFilePath)
  const activeFile = fileTabs.find(({ path }) => path === activeFilePath)
  const contextRef = usePanelRef()
  const layout = useRef(recall<Record<string, number> | undefined>('inspector-layout', undefined))
  const [contextOpen, setContextOpen] = useState(true)
  const directory = useWorkbench(s => s.directory)
  useEffect(() => {
    if (directory && contextRef.current?.isCollapsed()) contextRef.current.expand()
  }, [directory, contextRef])

  function toggleContext() {
    const panel = contextRef.current
    if (panel?.isCollapsed()) panel.expand()
    else panel?.collapse()
  }

  return (
      <Group defaultLayout={activeFile ? layout.current : undefined}
        onLayoutChanged={value => { if (activeFile) remember('inspector-layout', value) }}
        orientation="horizontal" id="inspector-split" className="h-full min-w-0">
        {activeFile && (
          <Panel id="inspector-preview-pane" defaultSize="58%" minSize="168px">
            <PreviewPane files={fileTabs} activeFile={activeFile} contextOpen={contextOpen} toggleContext={toggleContext} />
          </Panel>
        )}
        {activeFile && <Separator className="workbench-separator app-no-drag" aria-label="调整文件预览和项目侧栏宽度" />}
        <Panel id="inspector-context" panelRef={contextRef} minSize={activeFile ? '148px' : '0%'}
          collapsible={!!activeFile} onResize={(size) => setContextOpen(size.asPercentage > 0)}>
          <div className="flex h-full min-w-0 flex-col" inert={!!activeFile && !contextOpen}>
            <div id="inspector-files" className="h-full"><ProjectFilesPanel /></div>
          </div>
        </Panel>
      </Group>
  )
}

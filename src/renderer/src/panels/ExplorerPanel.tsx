import { useRemembered } from '../layout'
import { useCallback, useState } from 'react'
import { useWorkbench } from '../stores/workbench'
import { DirectoryEntries, useDirectoryListing } from './DirectoryTree'
import { Icon, shortPath } from './presentation'

function SystemDirectory({ path, showHidden, navigate, canLaunch }: {
  path: string; showHidden: boolean; navigate(path: string): void; canLaunch: boolean
}) {
  const list = useCallback((path: string) => window.workbench.explorer.listPath({ path, showHidden }), [showHidden])
  const { listing, reload } = useDirectoryListing(path, list)
  const currentPath = listing?.path || path
  const parentPath = listing?.parentPath
  const { openNewSessionAtPath } = useWorkbench.getState()

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
        <button type="button" className="quiet-button size-6 shrink-0" disabled={!parentPath}
          title="向上一级" aria-label="向上一级" onClick={() => { if (parentPath) navigate(parentPath) }}>
          <Icon name="arrowUp" className="size-3.5" />
        </button>
        <span className="min-w-0 flex-1 truncate text-xs text-muted" title={currentPath}>{currentPath}</span>
        <button type="button" className="quiet-button project-new h-6 shrink-0 gap-0.5 px-1 text-[11px]"
          disabled={!canLaunch} title={`在 ${currentPath} 新建对话`} aria-label="在当前目录新建对话"
          onClick={() => void openNewSessionAtPath(currentPath)}>
          <Icon name="plus" className="size-3" />对话
        </button>
      </div>
      <div aria-busy={!listing} className="min-h-0 flex-1 overflow-auto px-1 py-2">
        <DirectoryEntries path={path} listing={listing} onRetry={reload} source={{ list, navigate, canLaunch }} />
      </div>
    </>
  )
}

export function ExplorerPanel({ visible }: { visible: boolean }) {
  const shortcuts = useWorkbench((s) => s.explorerShortcuts)
  const loading = useWorkbench((s) => s.explorerLoading)
  const error = useWorkbench((s) => s.explorerError)
  const canLaunch = useWorkbench((s) => !!(s.status?.piAvailable && s.status.bridgeAvailable))
  const refreshShortcuts = useWorkbench((s) => s.refreshExplorerShortcuts)
  const [directory, setDirectory] = useRemembered<string | null>('ExplorerPanel.directory', null)
  const [showHidden, setShowHidden] = useRemembered('ExplorerPanel.showHidden', false)
  const [revision, setRevision] = useState(0)
  const path = directory ?? shortcuts?.home ?? (error ? '~' : null)

  return (
    <aside aria-labelledby="explorer-heading" className="flex h-full min-w-0 flex-col bg-surface">
      <header className="titlebar app-drag h-10 justify-between gap-1 pr-2.5 pl-10">
        <h2 id="explorer-heading" className="truncate text-[13px] font-semibold">系统目录</h2>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="app-no-drag quiet-button size-7 aria-pressed:bg-selected aria-pressed:text-accent"
            aria-label="显示隐藏文件" aria-pressed={showHidden} title={showHidden ? '隐藏隐藏文件' : '显示隐藏文件'}
            onClick={() => setShowHidden((value) => !value)}>
            <Icon name="eye" className="size-3.5" />
          </button>
          <button type="button" className="app-no-drag quiet-button size-7" aria-label="刷新目录" title="刷新目录"
            onClick={() => { setRevision((value) => value + 1); void refreshShortcuts() }}>
            <Icon name="refresh" className="size-3.5" />
          </button>
        </div>
      </header>
      {shortcuts && shortcuts.drives.length > 0 && (
        <nav aria-label="驱动器" className="flex max-h-24 shrink-0 flex-wrap items-center gap-1 overflow-y-auto border-b border-line px-2 py-1.5">
          {shortcuts.drives.map(root => (
            <button key={root} type="button" title={root} aria-label={`打开 ${root[0]} 盘`}
              aria-current={path?.slice(0, 3).toUpperCase() === root ? 'location' : undefined}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-card px-2 py-1 text-xs font-medium text-muted hover:bg-raised aria-[current=location]:bg-selected aria-[current=location]:text-accent"
              onClick={() => setDirectory(root)}>
              <Icon name="drive" className="size-3.5" />{root.slice(0, 2)}
            </button>
          ))}
        </nav>
      )}
      {shortcuts && shortcuts.shortcuts.length > 0 && (
        <nav aria-label="常用目录" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-2 py-1.5">
          {shortcuts.shortcuts.map(({ label, path: shortcut }) => (
            <button key={label} type="button" title={shortcut} aria-current={shortcut === path ? 'location' : undefined}
              className="shrink-0 rounded-full border border-line bg-card px-2 py-0.5 text-[11px] text-muted hover:bg-raised aria-[current=location]:bg-selected aria-[current=location]:text-accent"
              onClick={() => setDirectory(shortcut)}>{shortPath(label)}</button>
          ))}
        </nav>
      )}
      {error && <p role="status" className="mx-2 mt-2 rounded-md border border-warning/20 bg-warning/8 px-2 py-1 text-xs text-warning">{error}</p>}
      {path ? <SystemDirectory key={JSON.stringify([path, showHidden, revision])} path={path} showHidden={showHidden}
        canLaunch={canLaunch} navigate={setDirectory} /> : visible && (
        <p role="status" className="px-3 py-3 text-xs text-muted">{loading ? '正在读取常用目录…' : '正在准备系统目录…'}</p>
      )}
    </aside>
  )
}

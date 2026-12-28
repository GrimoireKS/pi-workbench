import { useRemembered } from '../layout'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FsEntry } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { DirectoryEntries, useDirectoryListing, type DirectorySource } from './DirectoryTree'
import { Icon, shortPath } from './presentation'

const projectChildPath: DirectorySource['childPath'] = (parent, { name }) => parent ? `${parent}/${name}` : name

function ProjectTree({ ptyId, root, filter }: { ptyId: string | null; root: string; filter: string }) {
  const [loadedFiles, setLoadedFiles] = useState(() => new Map<string, FsEntry[]>())
  const list = useCallback(async (relPath: string) => {
    const result = ptyId ? await window.workbench.explorer.listProjectDir({ ptyId, relPath })
      : await window.workbench.explorer.listPath({ path: relPath || root })
    setLoadedFiles((current) => new Map(current).set(relPath, result.entries.filter((entry) => !entry.isDirectory)))
    return result
  }, [ptyId, root])
  const { listing, reload } = useDirectoryListing('', list)
  const query = filter.trim().toLowerCase()
  const matches = useMemo(() => query
    ? [...loadedFiles.values()].flatMap((files) => files.filter(({ name }) => name.toLowerCase().includes(query)))
    : [], [loadedFiles, query])
  const filtering = !!query && !!listing && !listing.error
  const source = { list, childPath: ptyId ? projectChildPath : undefined }

  return (
    <div aria-busy={!listing} className="min-h-0 flex-1 overflow-auto px-1 py-2">
      {/* Keep opened branches and their loaded listings intact while showing filter results. */}
      <div hidden={filtering}>
        <DirectoryEntries path="" listing={listing} onRetry={reload} source={source} />
      </div>
      {filtering && (matches.length > 0
        ? <DirectoryEntries path="" listing={{ ...listing, entries: matches }} source={source} />
        : <p role="status" className="px-2 py-1 text-xs text-muted">已加载的目录中没有匹配的文件。</p>)}
    </div>
  )
}

export function ProjectFilesPanel() {
  const directory = useWorkbench(s => s.directory)
  const ptyId = useWorkbench(s => s.reading || s.directory ? null : s.activePtyId)
  const cwd = useWorkbench(s => s.directory ?? (s.reading ? s.reader?.cwd : s.tabs.find(t => t.ptyId === s.activePtyId)?.cwd))
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useRemembered('ProjectFilesPanel.filter', '')
  useEffect(() => { if (directory) setFilter('') }, [directory, setFilter])
  if (!ptyId && !cwd) {
    return <p className="px-3 py-4 text-xs leading-relaxed text-muted">打开或新建一个 Pi 会话后，这里将自动显示当前项目文件</p>
  }
  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="shrink-0 space-y-1.5 border-b border-line px-2.5 py-1.5">
        <h3 title={cwd ?? undefined} className="flex items-center gap-1.5 text-xs font-semibold">
          {directory && <button className="quiet-button shrink-0 p-1" onClick={() => useWorkbench.setState({ directory: null })}>返回项目</button>}
          <Icon name="folder" className="size-3.5 text-muted" />
          <span className="truncate">{cwd ? shortPath(cwd) : '等待终端工作目录…'}</span>
        </h3>
        <div className="flex items-center gap-1.5">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-raised px-1.5 text-muted focus-within:border-accent/60">
            <Icon name="search" className="size-3.5" />
            <input type="search" aria-label="按文件名筛选已加载的项目文件" placeholder="筛选文件…"
              value={filter} onChange={(event) => setFilter(event.target.value)}
              className="h-full min-w-0 flex-1 text-xs text-ink outline-none placeholder:text-muted" />
          </div>
          <button type="button" className="quiet-button size-7 shrink-0" aria-label="刷新项目文件" title="刷新项目文件"
            onClick={() => setRevision((value) => value + 1)}>
            <Icon name="refresh" className="size-3.5" />
          </button>
        </div>
      </div>
      {cwd && <ProjectTree key={JSON.stringify([ptyId, cwd, revision])} ptyId={ptyId} root={cwd} filter={filter} />}
    </div>
  )
}

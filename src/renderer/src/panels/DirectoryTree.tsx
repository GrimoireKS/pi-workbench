import { recall, remember } from '../layout'
import { useEffect, useState } from 'react'
import type { FsEntry, FsListResult } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { Icon } from './presentation'

type ListDirectory = (path: string) => Promise<FsListResult>
export interface DirectorySource {
  list: ListDirectory
  childPath?(parent: string, entry: FsEntry): string
  navigate?(path: string): void
  canLaunch?: boolean
}

// Callers key the tree by its root and scope, so old listings cannot appear under a new root.
export function useDirectoryListing(path: string, list: ListDirectory) {
  const [listing, setListing] = useState<FsListResult | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let current = true
    void list(path).then(
      (result) => { if (current) setListing(result) },
      () => { if (current) setListing({ path, parentPath: null, entries: [], error: '无法读取目录。' }) },
    )
    return () => { current = false }
  }, [path, list, revision])
  return {
    listing,
    reload() { setListing(null); setRevision((value) => value + 1) },
  }
}

function DirectoryBranch({ path, depth, source }: { path: string; depth: number; source: DirectorySource }) {
  const { listing, reload } = useDirectoryListing(path, source.list)
  return <DirectoryEntries path={path} depth={depth} source={source} listing={listing} onRetry={reload} />
}

function DirectoryRow({ entry, path, depth, source }: { entry: FsEntry; path: string; depth: number; source: DirectorySource }) {
  const key = 'tree:' + (source.navigate ? 'explorer:' : 'project:') + entry.path
  const [state, setState] = useState<'unopened' | 'expanded' | 'collapsed'>(() =>
    recall(key, false) ? 'expanded' : 'unopened')
  const { openNewSessionAtPath } = useWorkbench.getState()
  const expanded = state === 'expanded'
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1 pr-1" style={{ paddingLeft: indent(depth) }}>
        <button type="button" title={source.navigate ? `${entry.path}\n双击进入` : entry.path} aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1.5 text-left text-xs hover:bg-raised"
          onClick={(event) => {
            if (!source.navigate || event.detail < 2) {
              remember(key, expanded ? undefined : true)
              setState(expanded ? 'collapsed' : 'expanded')
            }
          }}
          onDoubleClick={source.navigate ? () => source.navigate?.(entry.path) : undefined}>
          <Icon name="chevron" className={`size-3 text-muted ${expanded ? 'rotate-90' : ''}`} />
          <Icon name="folder" className="size-3.5 text-muted" />
          <span className="truncate">{entry.name}</span>
        </button>
        <button type="button" className="quiet-button project-new size-6 shrink-0" title={`在 ${entry.path} 打开终端`}
          aria-label={`在 ${entry.name} 打开终端`} onClick={() => void useWorkbench.getState().openShell(entry.path)}>
          <Icon name="terminal" className="size-3" />
        </button>
        {source.navigate && (
          <button type="button" className="quiet-button project-new size-6 shrink-0"
            disabled={!source.canLaunch} aria-label={`在 ${entry.name} 新建对话`} title={`在 ${entry.path} 新建对话`}
            onClick={() => void openNewSessionAtPath(entry.path)}>
            <Icon name="plus" className="size-3" />
          </button>
        )}
      </div>
      {state !== 'unopened' && (
        <div hidden={!expanded}><DirectoryBranch path={path} depth={depth + 1} source={source} /></div>
      )}
    </li>
  )
}

function indent(depth: number) { return Math.min(depth, 8) * 10 + 4 }

export function DirectoryEntries({ path, listing, source, depth = 0, onRetry }: {
  path: string; listing: FsListResult | null; source: DirectorySource; depth?: number; onRetry?: () => void
}) {
  const { openFilePreview } = useWorkbench.getState()
  if (!listing || listing.error || !listing.entries.length) {
    return (
      <div className="mr-1 py-1" style={{ paddingLeft: indent(depth) + 4 }}>
        {listing?.error ? (
          <div className="flex flex-wrap items-center gap-x-2 rounded-md border border-warning/20 bg-warning/8 px-2 py-1 text-xs text-warning">
            <span role="status">{listing.error}</span>
            {onRetry && <button type="button" className="quiet-button px-1" onClick={onRetry}>重试</button>}
          </div>
        ) : <p role="status" className="py-1 text-xs text-muted">{listing ? '此目录为空。' : '正在读取目录…'}</p>}
      </div>
    )
  }
  return (
    <ul>
      {listing.entries.map((entry) => entry.isDirectory ? (
        <DirectoryRow key={entry.path} entry={entry} path={source.childPath?.(path, entry) ?? entry.path} depth={depth} source={source} />
      ) : (
        <li key={entry.path} className="pr-1" style={{ paddingLeft: indent(depth) }}>
          <button type="button" title={entry.path}
            className="flex w-full min-w-0 items-center gap-1.5 rounded-md py-1.5 pr-1 pl-[22px] text-left text-xs hover:bg-raised"
            onClick={() => openFilePreview(entry.path, entry.name)}>
            <Icon name="file" className="size-3.5 text-muted" />
            <span className="truncate">{entry.name}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

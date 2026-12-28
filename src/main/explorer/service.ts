import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { FsEntry, FsFileResult, FsListResult, SystemShortcuts, WorkbenchApi } from '../../shared/protocol'
import { isMissing, readRange, registerReadRoot, resolveWorkingDirectory, type ReadRoot } from '../fs-boundary'
import { windowsDrives } from './drives'
import type { PtyManager } from '../pty/manager'

const MAX_ENTRIES = 500
const PREVIEW_BYTES = 512 * 1024
const MAX_FILE_BYTES = 2 * 1024 * 1024
const skippedProjectNames = new Set(['.git', 'node_modules', '.DS_Store'])
const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
type ExplorerApi = WorkbenchApi['explorer']

function parentOf(path: string): string | null {
  const parent = dirname(path)
  return parent === path ? null : parent
}

function directoryError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'EACCES' || code === 'EPERM') return '无访问权限'
  if (isMissing(error)) return '目录不存在或不可用'
  return '无法读取目录'
}

async function listEntries(root: ReadRoot, relPath: string, path: string, include: (name: string) => boolean): Promise<FsEntry[]> {
  const entries = (await root.readDirectory(relPath))
    .filter((entry) => include(entry.name) && (entry.isDirectory() || entry.isFile()))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) ||
      naturalOrder.compare(a.name, b.name) || a.name.localeCompare(b.name))
    .slice(0, MAX_ENTRIES)

  const listing = await Promise.all(entries.map(async (entry): Promise<FsEntry | null> => {
    const childPath = join(path, entry.name)
    if (entry.isDirectory()) return { name: entry.name, path: childPath, isDirectory: true, size: 0 }
    try {
      const stats = await root.statPath(join(relPath, entry.name))
      return stats.isFile() ? { name: entry.name, path: childPath, isDirectory: false, size: Number(stats.size) } : null
    } catch { return null } // Skip a child that disappeared or became unsafe after enumeration.
  }))
  return listing.filter((entry) => entry !== null)
}

export class ExplorerService {
  private readonly home = homedir()

  constructor(private readonly pty: Pick<PtyManager, 'getCwd'>) {}

  async getShortcuts(): Promise<SystemShortcuts> {
    const windows = process.platform === 'win32'
    const drives = windows ? windowsDrives(this.home) : []
    const candidates = ['~', join('~', 'Documents', 'projects'), join('~', 'Documents'), join('~', 'Desktop')]
    if (!windows) candidates.push(parse(this.home).root)
    const shortcuts = await Promise.all(candidates.map(async (label) => {
      const path = await this.resolveDirectoryForSession(label).catch(() => null)
      return path === null ? null : { label, path }
    }))
    return { home: this.home, drives: await drives, shortcuts: shortcuts.filter((shortcut) => shortcut !== null) }
  }

  async listPath({ path: requestedPath, showHidden = false }: Parameters<ExplorerApi['listPath']>[0]): Promise<FsListResult> {
    let path = requestedPath
    try {
      path = this.systemPath(path)
      const root = await registerReadRoot(path)
      path = root.root
      const entries = await listEntries(root, '.', path, (name) => showHidden || (!name.startsWith('.') && name !== 'node_modules'))
      return { path, parentPath: parentOf(path), entries }
    } catch (error) {
      return { path, parentPath: isAbsolute(path) ? parentOf(path) : null, entries: [], error: directoryError(error) }
    }
  }

  async listProjectDir({ ptyId, relPath }: Parameters<ExplorerApi['listProjectDir']>[0]): Promise<FsListResult> {
    const cwd = this.pty.getCwd(ptyId)
    if (!cwd) return { path: '', parentPath: null, entries: [], error: '终端工作目录不可用' }
    if (isAbsolute(relPath) || relPath.includes('\0') || relPath.split(sep).includes('..')) {
      return { path: cwd, parentPath: null, entries: [], error: '无效的项目相对路径' }
    }
    let path = resolve(cwd, relPath)
    let parentPath = path === resolve(cwd) ? null : parentOf(path)
    try {
      const root = await registerReadRoot(cwd)
      path = resolve(root.root, relPath)
      parentPath = path === root.root ? null : parentOf(path)
      const entries = await listEntries(root, relPath, path, (name) => !skippedProjectNames.has(name))
      if (this.pty.getCwd(ptyId) !== cwd) {
        return { path, parentPath, entries: [], error: '终端工作目录已变更，请重试' }
      }
      return { path, parentPath, entries }
    } catch (error) {
      return { path, parentPath, entries: [], error: directoryError(error) }
    }
  }

  async readFile({ path }: Parameters<ExplorerApi['readFile']>[0]): Promise<FsFileResult> {
    try {
      const absolute = this.systemPath(path)
      // The system browser can start anywhere, but the final component must be a verified regular file.
      const root = await registerReadRoot(dirname(absolute))
      return await root.withFile(basename(absolute), async (file, stats, verifiedPath): Promise<FsFileResult> => {
        const size = Number(stats.size)
        if (size > MAX_FILE_BYTES) return { status: 'too_large', size }
        const data = await readRange(file, 0, Math.min(size, PREVIEW_BYTES))
        if (data.includes(0)) return { status: 'binary', size }
        const name = basename(verifiedPath)
        const truncated = data.length < size
        const content = truncated ? new StringDecoder('utf8').write(data) : data.toString('utf8')
        return { status: 'ok', name, path: verifiedPath, content, truncated, size, ext: extname(name).toLowerCase() }
      })
    } catch {
      return { status: 'error', message: '无法读取文件：路径无效、文件不可用或已发生变化。' }
    }
  }

  async resolveDirectoryForSession(path: string): Promise<string> {
    return resolveWorkingDirectory(this.systemPath(path))
  }

  private systemPath(path: string): string {
    if (path.length > 4096 || path.includes('\0')) throw new Error('Invalid filesystem path')
    const expanded = path === '~' ? this.home : path.startsWith(`~${sep}`) ? join(this.home, path.slice(2)) : path
    if (!isAbsolute(expanded)) throw new Error('Expected an absolute filesystem path')
    return resolve(expanded)
  }
}

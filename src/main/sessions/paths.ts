import { createHash } from 'node:crypto'
import { basename, dirname, extname, relative, sep } from 'node:path'

export function isProjectDirectory(name: string): boolean {
  return /^--.*--$/s.test(name)
}

export function isSessionFilename(name: string): boolean {
  return extname(name) === '.jsonl'
}

export function isSessionPath(root: string, path: string): boolean {
  const child = relative(root, path)
  const directory = dirname(child)
  return !directory.includes(sep) && isProjectDirectory(directory) && isSessionFilename(basename(child))
}

export function isIndexChange(root: string, path: string): boolean {
  const child = relative(root, path)
  return child === '' || (!child.includes(sep) && isProjectDirectory(child)) || isSessionPath(root, path)
}

export function makeKey(kind: 'session' | 'project' | 'run', canonicalPath: string): string {
  return `${kind}:${createHash('sha256').update(canonicalPath).digest('hex')}`
}

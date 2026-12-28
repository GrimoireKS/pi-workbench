import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerReadRoot } from '../fs-boundary'
import type { LocalTarget } from '../../shared/protocol'

export async function resolveLink(cwd: string, value: string): Promise<LocalTarget> {
  const match = /(?::(\d{1,8})(?::(\d{1,8}))?|#L(\d{1,8})(?:C(\d{1,8}))?)$/.exec(value)
  let target = match ? value.slice(0, match.index) : value
  if (/^file:/i.test(target)) target = fileURLToPath(target)
  if (process.platform === 'win32') target = target.replace(/^\/([a-z])\//i, '$1:/')
  const boundary = await registerReadRoot(cwd)
  const path = await boundary.resolvePath(resolve(cwd, target))
  const stats = await boundary.statPath(path)
  if (!stats.isDirectory() && !stats.isFile()) throw new Error('Unsupported link')
  return { path, directory: stats.isDirectory(), name: basename(path),
    line: Number(match?.[1] ?? match?.[3]) || undefined, column: Number(match?.[2] ?? match?.[4]) || undefined }
}

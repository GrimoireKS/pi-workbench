import { constants, type BigIntStats } from 'node:fs'
import { access, lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export class FsBoundaryError extends Error {}

function reject(): never {
  throw new FsBoundaryError('Path is outside the read boundary or changed during validation')
}

export function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

export function sameContents(a: BigIntStats, b: BigIntStats): boolean {
  return sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function isAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && isAbsolute(value) &&
    !value.includes('\0') && !value.split(sep).includes('..')
}

export async function resolveWorkingDirectory(cwd: string): Promise<string> {
  if (!isAbsolutePath(cwd)) reject()
  const path = await realpath(cwd)
  const before = await lstat(path, { bigint: true })
  if (!before.isDirectory()) reject()
  await access(path, constants.X_OK)
  if (await realpath(cwd) !== path || !sameFile(before, await lstat(path, { bigint: true }))) reject()
  return path
}

function relativeWithin(root: string, path: string): string | undefined {
  const child = relative(root, path)
  if (isAbsolute(child) || child.split(sep)[0] === '..') return undefined
  return child
}

function checkComponents(path: string): void {
  if (path.includes('\0') || path.split(sep).includes('..')) reject()
}

// Register only trusted roots. A system alias like /var -> /private/var is resolved
// here, but links anywhere below the registered directory are rejected.
export async function registerReadRoot(directory: string) {
  if (!isAbsolute(directory)) reject()
  checkComponents(directory)
  const alias = resolve(directory)
  const root = await realpath(alias)
  const anchor = await lstat(root, { bigint: true })
  if (!anchor.isDirectory()) reject()

  async function inspect(candidate: string) {
    checkComponents(candidate)
    const child = isAbsolute(candidate)
      ? relativeWithin(root, candidate) ?? relativeWithin(alias, candidate)
      : candidate
    if (child === undefined) reject()

    const parts = child.split(sep).filter((part) => part !== '' && part !== '.')
    let path = root
    let stats = await lstat(root, { bigint: true })
    if (!stats.isDirectory() || !sameFile(stats, anchor)) reject()
    const chain = [stats]
    for (const part of parts) {
      if (!stats.isDirectory()) reject()
      path = join(path, part)
      stats = await lstat(path, { bigint: true })
      if (stats.isSymbolicLink()) reject()
      chain.push(stats)
    }
    if (await realpath(path) !== path) reject()
    return { path, stats, chain }
  }

  function sameChain(a: BigIntStats[], b: BigIntStats[]): boolean {
    return a.length === b.length && a.every((item, index) => sameFile(item, b[index]))
  }

  async function withFile<T>(candidate: string, read: (file: FileHandle, stats: BigIntStats, path: string) => Promise<T>): Promise<T> {
    const before = await inspect(candidate)
    // Windows lacks O_NOFOLLOW; retain the component and handle identity checks below.
    if (!before.stats.isFile() || (process.platform !== 'win32' && constants.O_NOFOLLOW === undefined)) reject()
    const file = await open(before.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      // Node has no openat-style traversal; confirm both the component chain and fd identity.
      async function verify(): Promise<BigIntStats> {
        const after = await inspect(candidate)
        const opened = await file.stat({ bigint: true })
        if (!opened.isFile() || !sameFile(before.stats, opened) || !sameChain(before.chain, after.chain)) reject()
        return opened
      }
      const opened = await verify()
      const result = await read(file, opened, before.path)
      if (!sameContents(opened, await verify())) reject()
      return result
    } finally {
      await file.close()
    }
  }

  return {
    root,
    async resolvePath(candidate: string): Promise<string> {
      return (await inspect(candidate)).path
    },
    async resolveDirectory(candidate: string): Promise<string> {
      const { path, stats } = await inspect(candidate)
      if (!stats.isDirectory()) reject()
      return path
    },
    async statPath(candidate: string): Promise<BigIntStats> {
      return (await inspect(candidate)).stats
    },
    async readDirectory(candidate: string) {
      const before = await inspect(candidate)
      if (!before.stats.isDirectory()) reject()
      const entries = await readdir(before.path, { withFileTypes: true })
      if (!sameChain(before.chain, (await inspect(candidate)).chain)) reject()
      return entries
    },
    withFile,
    readFile(candidate: string, maxBytes = 64 * 1024): Promise<Buffer> {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid read limit')
      return withFile(candidate, async (file, stats) => {
        if (stats.size > BigInt(maxBytes)) throw new RangeError('File exceeds read limit')
        return readRange(file, 0, Number(stats.size))
      })
    },
  }
}

export type ReadRoot = Awaited<ReturnType<typeof registerReadRoot>>

export async function readRange(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const data = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await file.read(data, offset, length - offset, position + offset)
    if (bytesRead === 0) reject()
    offset += bytesRead
  }
  return data
}

import { appendFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'

let file: string | undefined
let pending = Promise.resolve()

export function startDiagnostics(directory: string, version: string): void {
  file = join(directory, 'workbench.log')
  record('startup', { version, platform: process.platform, arch: process.arch })
}

export function diagnosticsFile(): string {
  if (!file) throw new Error('Diagnostics unavailable')
  return file
}

// Only fixed diagnostic fields. Never persist argv, raw errors, paths, prompts or terminal data.
type Details = {
  version?: string; platform?: string; arch?: string; ptyId?: string; pid?: number
  mode?: string; runtime?: string; code?: number; elapsedMs?: number; reason?: string
  piAvailable?: boolean; bridgeAvailable?: boolean; count?: number
}

export function failureCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && /^E[A-Z0-9_]{1,40}$/.test(code) ? code : 'unknown'
}

export function record(event: string, details: Details = {}): void {
  const path = file
  if (!path) return
  const line = JSON.stringify({ time: new Date().toISOString(), event, ...details }) + '\n'
  pending = pending.then(async () => {
    const size = await stat(path).then(s => s.size, () => 0)
    if (size >= 1024 * 1024) await rename(path, path + '.1')
    await appendFile(path, line, { mode: 0o600 })
  }).catch(() => { console.warn('Could not write Workbench diagnostics.') })
}

export function flushDiagnostics(): Promise<void> { return pending }

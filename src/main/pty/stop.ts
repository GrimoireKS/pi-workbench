import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import type { IPty } from 'node-pty'
import { windowsSystemFile } from './launch'
import { record } from '../diagnostics'

function signal(pid: number, value: NodeJS.Signals | 0): boolean {
  try { process.kill(pid, value); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

async function waitFor(gone: () => boolean, timeout: number): Promise<boolean> {
  const deadline = performance.now() + timeout
  while (!gone()) {
    if (performance.now() >= deadline) return false
    await delay(50)
  }
  return true
}

function taskkill(pid: number, force: boolean): Promise<void> {
  const args = ['/PID', String(pid), '/T']
  if (force) args.push('/F')
  return new Promise((resolve, reject) => {
    execFile(windowsSystemFile('taskkill.exe', process.env), args,
      { windowsHide: true, timeout: force ? 2500 : 1200 }, error => error ? reject(error) : resolve())
  })
}

export async function stopGroup(terminal: IPty, hasExited: () => boolean): Promise<void> {
  const pid = terminal.pid
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new Error('Invalid terminal PID')
  if (process.platform === 'win32') {
    // A successful command only proves the request was accepted. Wait for PTY exit
    // or an absent PID, and never signal the PID again after observing exit.
    const gone = () => hasExited() || !signal(pid, 0)
    if (gone()) return
    try { await taskkill(pid, false) } catch { /* Console applications may require /F. */ }
    if (await waitFor(gone, 800)) return
    record('force-stop', { pid })
    try { await taskkill(pid, true) } catch { /* Check for an exit race before falling back. */ }
    if (await waitFor(gone, 500)) return
    if (gone()) return
    terminal.kill()
    if (await waitFor(gone, 1500)) return
  } else {
    // node-pty creates a separate process group. A shell exiting alone is insufficient.
    if (!signal(-pid, 'SIGTERM')) return
    const gone = () => !signal(-pid, 0)
    if (await waitFor(gone, 2000)) return
    record('force-stop', { pid })
    if (!signal(-pid, 'SIGKILL') || await waitFor(gone, 1500)) return
  }
  throw new Error('Could not confirm terminal shutdown')
}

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

// Darwin can report EPERM while the last group member is a zombie.
// Only ESRCH confirms that the whole group has disappeared.
function groupGone(pid: number): boolean {
  try { return !signal(-pid, 0) }
  catch (error) {
    if (process.platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'EPERM') return false
    throw error
  }
}

async function signalGroup(pid: number, value: NodeJS.Signals): Promise<boolean> {
  try { return signal(-pid, value) }
  catch (error) {
    // The last process may have started exiting before we sent the signal.
    if (process.platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'EPERM' &&
        await waitFor(() => groupGone(pid), 300)) return false
    throw error
  }
}

function taskkill(pid: number, force: boolean): Promise<void> {
  const args = ['/PID', String(pid), '/T']
  if (force) args.push('/F')
  return new Promise((resolve, reject) => {
    execFile(windowsSystemFile('taskkill.exe', process.env), args,
      { windowsHide: true, timeout: force ? 2500 : 1200 }, error => error ? reject(error) : resolve())
  })
}

// node-pty 1.1.0 leaves the ConPTY pipe worker listening after external
// termination. Its public kill() would also enumerate processes using a stale
// PID. Release only our own handles, and only after the process has exited.
function releaseWindowsPipes(terminal: IPty): void {
  const agent = (terminal as IPty & {
    _agent?: {
      _conoutSocketWorker?: { dispose?: () => void }
      inSocket?: { destroy?: () => void }
    }
  })._agent
  try {
    agent?._conoutSocketWorker?.dispose?.()
    agent?.inSocket?.destroy?.()
  } catch {
    record('pipe-disposal-failed', { pid: terminal.pid })
  }
}

export async function stopGroup(terminal: IPty, hasExited: () => boolean): Promise<void> {
  const pid = terminal.pid
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new Error('Invalid terminal PID')
  if (process.platform === 'win32') {
    // A successful command only proves the request was accepted. Wait for PTY exit
    // or an absent PID, and never signal the PID again after observing exit.
    const gone = () => hasExited() || !signal(pid, 0)
    if (gone()) return releaseWindowsPipes(terminal)
    try { await taskkill(pid, false) } catch { /* Console applications may require /F. */ }
    if (await waitFor(gone, 800)) return releaseWindowsPipes(terminal)
    record('force-stop', { pid })
    try { await taskkill(pid, true) } catch { /* Check for an exit race before falling back. */ }
    if (await waitFor(gone, 500)) return releaseWindowsPipes(terminal)
    terminal.kill()
    if (await waitFor(gone, 1500)) return releaseWindowsPipes(terminal)
  } else {
    // node-pty creates a separate process group. A shell exiting alone is insufficient.
    if (!await signalGroup(pid, 'SIGTERM')) return
    const gone = () => groupGone(pid)
    if (await waitFor(gone, 2000)) return
    record('force-stop', { pid })
    if (!await signalGroup(pid, 'SIGKILL') || await waitFor(gone, 1500)) return
  }
  throw new Error('Could not confirm terminal shutdown')
}

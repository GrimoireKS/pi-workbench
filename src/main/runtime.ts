import { constants } from 'node:fs'
import { access, mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import { Recovery } from './recovery'
import { record, startDiagnostics } from './diagnostics'
import type { WorkbenchStatus } from '../shared/protocol'
import { getLoginEnvironment } from './env'
import { ExplorerService } from './explorer/service'
import { PtyManager } from './pty/manager'
import { SessionsClient } from './sessions/client'
import { SettingsStore } from './settings/store'
import { SubagentObserver } from './subagents/observer'

async function resolveBridgePath(): Promise<string | null> {
  const candidate = join(
    app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
    'pi-bridge-extension.ts',
  )
  try {
    const path = await realpath(candidate)
    await access(path, constants.R_OK)
    return (await stat(path)).isFile() ? path : null
  } catch {
    return null
  }
}

// Sessions, observers, PTYs and their screen buffers have one shared lifetime.
// Renderer reconnects and replacement windows only attach listeners.
export async function createRuntime() {
  const environment = getLoginEnvironment()
  const bridgePath = resolveBridgePath()
  const login = await environment
  const status = bridgePath.then((bridge): WorkbenchStatus => ({
    piAvailable: login.piPath !== null,
    bridgeAvailable: bridge !== null,
  }))
  const sessionsRoot = join(login.env.PI_CODING_AGENT_DIR ? resolve(login.env.PI_CODING_AGENT_DIR)
    : join(homedir(), '.pi', 'agent'), 'sessions')
  const userData = app.getPath('userData')
  await mkdir(userData, { recursive: true })
  startDiagnostics(userData, app.getVersion())
  void status.then(value => record('environment', value))
  const settings = await SettingsStore.load(userData)

  const sessions = new SessionsClient(sessionsRoot, join(userData, 'sessions.sqlite3'),
    pathToFileURL(join(import.meta.dirname, 'worker.js')))
  let pty: PtyManager | undefined
  let subagents: SubagentObserver | undefined
  let disposal: Promise<void> | undefined
  const dispose = () => disposal ??= (async () => {
    const results = await Promise.allSettled([pty?.closeAll(), subagents?.dispose(), sessions.dispose()])
    if (results.some((result) => result.status === 'rejected')) console.warn('Workbench cleanup did not fully complete.')
  })()

  try {
    const manager = pty = await PtyManager.create({ sessions, sessionsRoot, environment, bridgePath, settings })
    const explorer = new ExplorerService(manager)
    const observer = subagents = new SubagentObserver(manager, login.env.PI_SUBAGENTS_TEMP_ROOT)
    manager.on('spawn', (cwd) => observer.addWorkingDirectory(cwd))
    manager.on('bindings', () => observer.recomputeAttribution())

    return { settings, status, sessions, explorer, subagents: observer, pty: manager, recovery: new Recovery(), dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

export type WorkbenchRuntime = Awaited<ReturnType<typeof createRuntime>>

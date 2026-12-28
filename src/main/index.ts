import { constants } from 'node:fs'
import { access, mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog } from 'electron'
import { confirmClose } from './close-confirmation'
import { flushDiagnostics, record, startDiagnostics } from './diagnostics'
import type { WorkbenchStatus } from '../shared/protocol'
import { getLoginEnvironment } from './env'
import { ExplorerService } from './explorer/service'
import { registerIpc } from './ipc'
import { PtyManager } from './pty/manager'
import { SessionsClient } from './sessions/client'
import { SettingsStore } from './settings/store'
import { SubagentObserver } from './subagents/observer'

const rendererFile = join(import.meta.dirname, '../renderer/index.html')
let mainWindow: BrowserWindow | null = null
let opening: Promise<void> | undefined
let closing: Promise<void> | undefined
let requestWindowClose: (() => Promise<boolean>) | undefined
let quitting = false
let mayQuit = false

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

function getDevRendererUrl(): URL | undefined {
  if (app.isPackaged || !process.env.ELECTRON_RENDERER_URL) return
  const url = new URL(process.env.ELECTRON_RENDERER_URL)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Expected a local renderer dev server')
  }
  return url
}

async function createWindow(): Promise<void> {
  const devUrl = getDevRendererUrl()
  const rendererUrl = devUrl?.href ?? pathToFileURL(rendererFile).href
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
  if (quitting) return

  const sessions = new SessionsClient(sessionsRoot, join(userData, 'sessions.sqlite3'),
    pathToFileURL(join(import.meta.dirname, 'worker.js')))
  let pty: PtyManager | undefined
  let subagents: SubagentObserver | undefined
  let unregister: (() => void) | undefined
  let disposal: Promise<void> | undefined
  const dispose = () => disposal ??= (async () => {
    unregister?.()
    const results = await Promise.allSettled([pty?.closeAll(), subagents?.dispose(), sessions.dispose()])
    if (results.some((result) => result.status === 'rejected')) console.warn('Workbench cleanup did not fully complete.')
  })()

  try {
    const manager = pty = await PtyManager.create({ sessions, sessionsRoot, environment, bridgePath, settings })
    if (quitting) { await dispose(); return }
    const explorer = new ExplorerService(manager)
    const observer = subagents = new SubagentObserver(manager, login.env.PI_SUBAGENTS_TEMP_ROOT)
    manager.on('spawn', (cwd) => observer.addWorkingDirectory(cwd))
    manager.on('bindings', () => observer.recomputeAttribution())

    const window = new BrowserWindow({
      title: 'Pi Workbench',
      ...(process.platform === 'darwin' && {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 14, y: 13 },
      }),
      backgroundColor: '#faf9f7',
      width: 1280,
      height: 800,
      minWidth: 860,
      minHeight: 480,
      show: false,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    })
    mainWindow = window
    let preparing: Promise<boolean> | undefined
    const prepare = (): Promise<boolean> => {
      if (preparing) return preparing
      const tabs = manager.list()
      if (!confirmClose(window, tabs, true)) {
        record('window-close-cancelled', { count: tabs.length })
        return Promise.resolve(false)
      }
      preparing = manager.stopAll().then(() => true, () => {
        preparing = undefined
        if (!window.isDestroyed()) dialog.showMessageBoxSync(window, {
          type: 'error', message: '仍有终端未能确认退出，窗口已保留。',
          detail: '请重试关闭，或在设置中查看诊断日志。',
        })
        return false
      })
      return preparing
    }
    requestWindowClose = prepare
    window.on('close', event => {
      event.preventDefault()
      if (quitting) return
      void prepare().then(ok => {
        if (ok && !window.isDestroyed()) window.destroy()
      })
    })
    window.once('ready-to-show', () => { if (!quitting) window.show() })
    window.once('closed', () => {
      mainWindow = null
      requestWindowClose = undefined
      const cleanup = closing = dispose()
      void cleanup.finally(() => { if (closing === cleanup) closing = undefined })
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      record('renderer-gone', { reason: details.reason, code: details.exitCode })
      if (!window.isDestroyed()) window.destroy()
    })
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.on('will-frame-navigate', (event) => event.preventDefault())
    window.webContents.on('will-redirect', (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    unregister = registerIpc({ window, rendererUrl, status, settings, sessions, pty: manager, subagents: observer, explorer })
    if (devUrl) await window.loadURL(devUrl.href)
    else await window.loadFile(rendererFile)
  } catch (error) {
    const closedDuringLoad = disposal !== undefined
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
    await dispose()
    if (!quitting && !closedDuringLoad) throw error
  }
}

function showWorkbench(): void {
  if (quitting || opening || mainWindow) return
  opening = (async () => {
    await closing
    if (!quitting) await createWindow()
  })().catch(() => {
    record('window-load-failed')
    console.error('Pi Workbench could not load its window.')
    app.exit(1)
  }).finally(() => { opening = undefined })
}

function focusWorkbench(): void {
  if (!mainWindow) { showWorkbench(); return }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => { if (app.isReady() && !quitting) focusWorkbench() })
  app.on('before-quit', event => {
    if (mayQuit) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void (async () => {
      await opening
      if (requestWindowClose && !await requestWindowClose()) { quitting = false; return }
      mainWindow?.destroy()
      await closing
      record('quit')
      await flushDiagnostics()
      mayQuit = true
      app.quit()
    })().catch(() => {
      quitting = false
      record('quit-failed')
    })
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !quitting) app.quit() })
  void app.whenReady().then(() => {
    app.on('activate', focusWorkbench)
    showWorkbench()
  })
}

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog } from 'electron'
import { confirmClose } from './close-confirmation'
import { flushDiagnostics, record } from './diagnostics'
import { registerIpc } from './ipc'
import { createRuntime, type WorkbenchRuntime } from './runtime'
import { recoverRenderer } from './recovery'

let runtime: WorkbenchRuntime | undefined
const rendererFile = join(import.meta.dirname, '../renderer/index.html')
let mainWindow: BrowserWindow | null = null
let opening: Promise<void> | undefined
let closing: Promise<void> | undefined
let requestWindowClose: (() => Promise<boolean>) | undefined
let quitting = false
let mayQuit = false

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
  const current = runtime ??= await createRuntime()
  if (quitting) { await current.dispose(); runtime = undefined; return }
  attachWindow(current, rendererUrl)
}

function attachWindow(current: WorkbenchRuntime, rendererUrl: string): void {
  const manager = current.pty
  let intentional = false
  const window = new BrowserWindow({
    title: 'Pi Workbench',
    icon: join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'icon.png'),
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
      webgl: !app.commandLine.hasSwitch('disable-webgl'),
    },
  })
  mainWindow = window
  let preparing: Promise<boolean> | undefined
  const prepare = (): Promise<boolean> => {
    if (preparing) return preparing
    const tabs = manager.list().filter(tab => !tab.exitNotice)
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
      if (ok && !window.isDestroyed()) { intentional = true; window.destroy() }
    })
  })
  window.once('ready-to-show', () => { if (!quitting) window.show() })
  const recovery = recoverRenderer(window, rendererUrl, manager, current.recovery)
  const unregister = registerIpc({ window, rendererUrl, ...current, ready: recovery.ready })
  window.once('closed', () => {
    recovery.dispose()
    unregister()
    mainWindow = null
    requestWindowClose = undefined
    if (!quitting && !intentional) {
      record('window-replaced')
      setImmediate(() => { if (!quitting && runtime === current) showWorkbench() })
      return
    }
    runtime = undefined
    const cleanup = closing = current.dispose()
    void cleanup.finally(() => { if (closing === cleanup) closing = undefined })
  })
  recovery.load()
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
      if (runtime) { await runtime.dispose(); runtime = undefined }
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
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !quitting && !runtime) app.quit() })
  void app.whenReady().then(() => {
    app.on('activate', focusWorkbench)
    showWorkbench()
  })
}

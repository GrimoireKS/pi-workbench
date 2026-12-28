import { WebContentsView, session, type BrowserWindow } from 'electron'
import type { WebAction, WebState } from '../shared/protocol'

function safeUrl(value: string): string | undefined {
  const url = URL.parse(value)
  if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 4096) return url.href
}

export function createBrowser(window: BrowserWindow) {
  const host = window.webContents
  let view: WebContentsView | undefined
  let error = ''
  const preventDownload = (event: Electron.Event) => event.preventDefault()
  function create() {
    const isolated = session.fromPartition('inspector-browser')
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.on('will-download', preventDownload)
    const child = new WebContentsView({ webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, session: isolated,
      webviewTag: false, webSecurity: true, disableDialogs: true,
    } })
    child.setVisible(false)
    window.contentView.addChildView(child)
    const web = child.webContents
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    web.on('will-navigate', event => { if (!safeUrl(event.url)) event.preventDefault() })
    web.on('will-redirect', event => { if (!safeUrl(event.url)) event.preventDefault() })
    web.on('did-start-navigation', event => { if (event.isMainFrame) error = '' })
    web.on('did-fail-load', (_, code, description, _url, main) => {
      if (main && code !== -3) error = description
    })
    web.on('render-process-gone', () => { error = '页面进程已退出，请刷新。' })
    return child
  }
  function hide() { view?.setVisible(false) }
  host.on('render-process-gone', hide)
  host.on('did-start-loading', hide)
  function dispose() {
    host.off('render-process-gone', hide)
    host.off('did-start-loading', hide)
    if (view) session.fromPartition('inspector-browser').off('will-download', preventDownload)
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
    view = undefined
  }
  function run(request: WebAction): WebState {
    if (request.action === 'hide') { hide(); host.focus() }
    else if (request.action !== 'state') view ??= create()
    const web = view?.webContents
    if (!web || !view) return { url: '', back: false, forward: false, loading: false, error }
    const history = web.navigationHistory
    switch (request.action) {
      case 'go': {
        const url = safeUrl(request.url)
        if (!url) throw new Error('Invalid URL')
        void web.loadURL(url).catch(() => { /* did-fail-load supplies the error */ })
        break
      }
      case 'bounds': {
        const [w, h] = window.getContentSize()
        const { x, y, width, height } = request
        view.setBounds({ x, y, width: Math.max(0, Math.min(width, w - x)), height: Math.max(0, Math.min(height, h - y)) })
        view.setVisible(width > 0 && height > 0)
        break
      }
      case 'back': if (history.canGoBack()) history.goBack(); break
      case 'forward': if (history.canGoForward()) history.goForward(); break
      case 'reload': web.reload(); break
      case 'stop': web.stop(); break
    }
    return { url: web.getURL(), loading: web.isLoading(), back: history.canGoBack(), forward: history.canGoForward(), error }
  }
  return { run, dispose }
}

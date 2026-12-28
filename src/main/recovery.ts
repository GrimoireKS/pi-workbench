import type { BrowserWindow } from 'electron'
import { record } from './diagnostics'
import type { PtyManager } from './pty/manager'

// This state survives replacement of either the renderer or the BrowserWindow.
// UI preferences are opaque, bounded, in-memory data. They never authorize IPC.
export class Recovery {
  layout = ''
  safe = false
  private crashes: number[] = []

  failure(): number {
    const now = Date.now()
    this.crashes = this.crashes.filter(t => now - t < 60_000)
    this.crashes.push(now)
    if (this.crashes.length >= 3) this.safe = true
    return this.crashes.length
  }

  retry(): void { this.crashes = [] }
}

const retryUrl = 'https://retry.invalid/'
const fallback = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Pi Workbench · 恢复</title><style>body{background:#191d24;color:#eee;font:16px system-ui;margin:12vh 12vw}a{color:#85d5ce}</style>
<h2>界面多次加载失败</h2><p>已暂停自动重试。后台终端仍在运行，关闭窗口会结束任务。</p>
<a href="${retryUrl}">以兼容模式重新连接</a></html>`)

export function recoverRenderer(window: BrowserWindow, url: string, pty: PtyManager, state: Recovery) {
  const contents = window.webContents
  let timer: NodeJS.Timeout | undefined
  let generation = 0
  let suspended = false
  let disposed = false

  function load(): void {
    if (disposed || window.isDestroyed()) return
    const id = ++generation
    clearTimeout(timer)
    timer = setTimeout(() => { if (id === generation) failed('startup-timeout') }, 15_000)
    void window.loadURL(url).catch(() => {
      if (id === generation) failed('load-error')
    })
  }

  function failed(reason: string): void {
    if (disposed || window.isDestroyed()) return
    generation++
    clearTimeout(timer)
    pty.setOutputReady(false)
    const count = state.failure()
    record('renderer-recovery', { reason, count })
    if (count > 3 || suspended) {
      if (suspended) return
      suspended = true
      void window.loadURL(fallback).catch(() => record('fallback-load-failed'))
      return
    }
    timer = setTimeout(load, count === 2 ? 2000 : 0)
  }

  contents.on('render-process-gone', (_event, details) => {
    record('renderer-gone', { reason: details.reason, code: details.exitCode })
    failed(details.reason)
  })
  contents.on('will-navigate', event => {
    event.preventDefault()
    if (suspended && event.url === retryUrl) {
      suspended = false
      state.retry()
      load()
    }
  })
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame) event.preventDefault()
  })
  contents.on('will-redirect', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return {
    load,
    ready() {
      if (suspended || disposed) return
      clearTimeout(timer)
      timer = undefined
    },
    dispose() { disposed = true; generation++; clearTimeout(timer) },
  }
}

import { isListOrder } from '../shared/sorting'
import type { Recovery } from './recovery'
import { confirmClose } from './close-confirmation'
import { diagnosticsFile, flushDiagnostics, record } from './diagnostics'
import { resolveLink } from './explorer/link'
import { createBrowser } from './browser'
import { createSampler } from './machine'
import { validate } from './settings/store'
import { clipboard, Menu, dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { IPC, type PtyExit, type PtyTabState, type WorkbenchStatus } from '../shared/protocol'
import type { ExplorerService } from './explorer/service'
import type { PtyManager } from './pty/manager'
import type { PtyOutputBatch } from './pty/screen'
import type { SessionsClient } from './sessions/client'
import { validateSessionSearch } from './sessions/messages'
import type { SettingsStore } from './settings/store'
import type { SubagentObserver } from './subagents/observer'
import { tailSubagentLog } from './subagents/tail'

interface Options {
  window: BrowserWindow
  rendererUrl: string
  status: Promise<WorkbenchStatus>
  settings: SettingsStore
  sessions: SessionsClient
  pty: PtyManager
  recovery: Recovery
  ready(): void
  subagents: SubagentObserver
  explorer: ExplorerService
}

type Channel = (typeof IPC)[keyof typeof IPC]

function invalid(): never { throw new Error('Invalid Workbench request') }

function fields(args: unknown[], required: string[], optional: string[] = []): Record<string, unknown> {
  const value = args[0]
  if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const keys = Object.keys(value)
  if (!required.every((key) => Object.hasOwn(value, key)) ||
      keys.some((key) => !required.includes(key) && !optional.includes(key))) invalid()
  return value as Record<string, unknown>
}

function text(value: unknown, max: number, min = 1): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) invalid()
  return value
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid()
  return value
}

function keyOf(value: unknown, kind: 'session' | 'project' | 'run'): string {
  const key = text(value, kind.length + 65, kind.length + 65)
  if (!key.startsWith(`${kind}:`) || !/^[0-9a-f]{64}$/.test(key.slice(kind.length + 1))) invalid()
  return key
}

function terminalId(value: unknown): string {
  const id = text(value, 36, 36)
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) invalid()
  return id
}

function explorerPath(value: unknown, min = 1): string {
  const path = text(value, 4096, min)
  if (path.includes('\0')) invalid()
  return path
}

export function registerIpc({ window, rendererUrl, status, settings, sessions, pty, subagents, explorer, recovery, ready }: Options): () => void {
  const contents = window.webContents
  const cleanup: (() => void)[] = []
  let disposed = false
  let pickingDirectory = false

  function canSend(): boolean {
    // WebContents can outlive its RenderFrameHost between a crash and reload.
    try {
      return !disposed && !window.isDestroyed() && !contents.isDestroyed() &&
        !contents.isCrashed() && contents.mainFrame?.url === rendererUrl
    } catch { return false }
  }

  function authorized(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    try { return event.sender === contents && canSend() && event.senderFrame === contents.mainFrame } catch { return false }
  }

  function invoke(channel: Channel, handler: (args: unknown[]) => unknown): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!authorized(event)) throw new Error('Unauthorized Workbench request')
      return handler(args)
    })
    cleanup.push(() => ipcMain.removeHandler(channel))
  }

  function receive(channel: Channel, handler: (args: unknown[]) => void): void {
    const listener = (event: IpcMainEvent, ...args: unknown[]) => {
      if (!authorized(event)) return
      try { handler(args) } catch { /* Ignore malformed one-way messages. */ }
    }
    ipcMain.on(channel, listener)
    cleanup.push(() => { ipcMain.off(channel, listener) })
  }

  function send(channel: Channel, ...args: unknown[]): void {
    if (!canSend()) return
    try { contents.send(channel, ...args) } catch { /* The renderer may have gone away. */ }
  }

  const browser = createBrowser(window)
  const sampler = createSampler(pty)
  cleanup.push(browser.dispose, sampler.dispose)
  invoke(IPC.browser, args => {
    const { action } = fields(args, ['action'], ['url', 'x', 'y', 'width', 'height'])
    if (action === 'bounds') {
      const { x, y, width, height } = fields(args, ['action', 'x', 'y', 'width', 'height'])
      return browser.run({ action, x: integer(x, 0), y: integer(y, 0), width: integer(width, 0, 32768), height: integer(height, 0, 32768) })
    }
    if (action === 'go') return browser.run({ action, url: text(fields(args, ['action', 'url']).url, 4096) })
    if (action === 'back' || action === 'forward' || action === 'reload' || action === 'hide' || action === 'state' || action === 'stop') {
      return browser.run({ action })
    }
    invalid()
  })
  invoke(IPC.machine, args => {
    if (args.length) invalid()
    return sampler.sample()
  })
  invoke(IPC.link, args => {
    const { ptyId, target } = fields(args, ['ptyId', 'target'])
    const cwd = pty.getCwd(terminalId(ptyId))
    if (!cwd) invalid()
    return resolveLink(cwd, explorerPath(target))
  })
  invoke(IPC.openShell, async args => {
    const { path, shell } = fields(args, ['path', 'shell'])
    const current = settings.get().settings
    const { terminal } = validate({ ...current, terminal: { ...current.terminal, mode: 'shell', shell } }, process.platform)
    const cwd = await explorer.resolveDirectoryForSession(explorerPath(path))
    if (!canSend()) invalid()
    return pty.openShell(cwd, terminal.shell)
  })
  invoke(IPC.history, args => {
    const { sessionKey, branch, query, page } = fields(args, ['sessionKey', 'branch', 'query', 'page'])
    return sessions.history({ sessionKey: keyOf(sessionKey, 'session'), branch: text(branch, 256, 0),
      query: text(query, 200, 0), page: integer(page, -1) })
  })
  invoke(IPC.menu, async args => {
    const key = text(fields(args, ['key']).key, 80)
    const session = key.startsWith('session:') ? await sessions.resolveSession(keyOf(key, 'session')) : null
    const project = session ?? await sessions.resolveProject(keyOf(key, 'project'))
    if (!project || !canSend()) invalid()
    const items = session ? [['浏览会话', 'browse'], ['恢复会话', 'resume'], ['定位 Pi 会话文件', 'reveal'],
      ['复制会话路径', 'path'], ['复制会话 ID', 'id']] : [['进入项目', 'project'], ['新建会话', 'new']]
    items.push(['打开项目文件夹', 'directory'], ['复制项目路径', 'cwd'], ['在右栏打开终端', 'shell'])
    const choice = await new Promise<string>(resolve => {
      const menu = Menu.buildFromTemplate(items.map(([label, value]) => ({ label, click: () => resolve(value) })))
      menu.popup({ window, callback: () => setImmediate(() => resolve('')) })
    })
    if (!canSend()) return ''
    if (choice === 'directory') {
      const cwd = await explorer.resolveDirectoryForSession(project.cwd)
      if (await shell.openPath(cwd)) throw new Error('Cannot open project')
    } else if (choice === 'cwd') await clipboard.writeText(project.cwd)
    else if (session && choice === 'reveal') shell.showItemInFolder(await pty.validSessionPath(session.path))
    else if (session && choice === 'path') await clipboard.writeText(session.path)
    else if (session && choice === 'id') await clipboard.writeText(session.sessionId)
    return choice
  })
  invoke(IPC.recover, args => {
    if (args.length) invalid()
    return { layout: recovery.layout, safe: recovery.safe }
  })
  receive(IPC.saveLayout, args => {
    if (args.length !== 1) invalid()
    recovery.layout = text(args[0], 256 * 1024, 0)
  })
  invoke(IPC.showDiagnostics, async args => {
    if (args.length) invalid()
    await flushDiagnostics()
    shell.showItemInFolder(diagnosticsFile())
  })
  invoke(IPC.status, (args) => {
    if (args.length) invalid()
    return status
  })
  invoke(IPC.settingsGet, (args) => {
    if (args.length) invalid()
    return settings.get()
  })
  invoke(IPC.settingsSave, (args) => {
    if (args.length !== 1) invalid()
    return settings.save(args[0])
  })
  invoke(IPC.sessionList, (args) => {
    const { filter, cursor, order, projectKey } = fields(args, ['filter'], ['cursor', 'order', 'projectKey'])
    if (order !== undefined && !isListOrder(order)) invalid()
    const query = text(filter, 512, 0)
    if (query.includes('\0')) invalid()
    const page = cursor === undefined ? undefined : text(cursor, 80 * 1024)
    if (page !== undefined && /[^a-zA-Z0-9_-]/.test(page)) invalid()
    return sessions.list({ filter: query, cursor: page, order, projectKey: projectKey === undefined ? undefined : keyOf(projectKey, 'project') })
  })
  invoke(IPC.sessionSearch, (args) => {
    if (args.length !== 1) invalid()
    return sessions.search(validateSessionSearch(args[0]))
  })
  invoke(IPC.ptyList, (args) => {
    if (args.length) invalid()
    return pty.list()
  })
  invoke(IPC.ptyOpenSession, (args) => pty.openSession(keyOf(fields(args, ['sessionKey']).sessionKey, 'session')))
  invoke(IPC.ptyOpenNew, (args) => pty.openNew(keyOf(fields(args, ['projectKey']).projectKey, 'project')))
  invoke(IPC.ptyPickAndOpenNew, async (args) => {
    if (args.length) invalid()
    if (pickingDirectory) return null
    pickingDirectory = true
    try {
      const result = await dialog.showOpenDialog(window, {
        title: '选择文件夹新建 Pi 会话',
        properties: ['openDirectory', 'createDirectory'],
      })
      const directory = result.filePaths[0]
      if (result.canceled || !directory || !canSend()) return null
      return await pty.openNewInDirectory(directory)
    } finally {
      pickingDirectory = false
    }
  })
  invoke(IPC.ptyWrite, (args) => {
    const { ptyId, data } = fields(args, ['ptyId', 'data'])
    pty.write(terminalId(ptyId), text(data, 64 * 1024, 0))
  })
  invoke(IPC.ptyResize, (args) => {
    const { ptyId, cols, rows } = fields(args, ['ptyId', 'cols', 'rows'])
    pty.resize(terminalId(ptyId), integer(cols, 1, 1000), integer(rows, 1, 1000))
  })
  invoke(IPC.ptyClose, async args => {
    const id = terminalId(fields(args, ['ptyId']).ptyId)
    if (!confirmClose(window, pty.list().filter(tab => tab.ptyId === id && !tab.exitNotice), false)) {
      record('close-cancelled', { ptyId: id })
      return false
    }
    await pty.close(id)
    return true
  })
  receive(IPC.ptyOutputReady, (args) => {
    if (args.length !== 1 || typeof args[0] !== 'boolean') invalid()
    pty.setOutputReady(args[0])
    if (args[0]) ready()
  })
  receive(IPC.ptyOutputAck, (args) => {
    const { ptyId, seq } = fields(args, ['ptyId', 'seq'])
    pty.acknowledge(terminalId(ptyId), integer(seq, 1))
  })
  invoke(IPC.subagentList, (args) => {
    if (args.length) invalid()
    return subagents.list()
  })
  invoke(IPC.subagentTail, (args) => {
    const { runKey, stepIndex } = fields(args, ['runKey', 'stepIndex'])
    return tailSubagentLog(subagents, keyOf(runKey, 'run'), integer(stepIndex, 0))
  })
  invoke(IPC.explorerGetShortcuts, (args) => {
    if (args.length) invalid()
    return explorer.getShortcuts()
  })
  invoke(IPC.explorerListPath, (args) => {
    const { path, showHidden } = fields(args, ['path'], ['showHidden'])
    if (showHidden !== undefined && typeof showHidden !== 'boolean') invalid()
    return explorer.listPath({ path: explorerPath(path), showHidden })
  })
  invoke(IPC.explorerListProjectDir, (args) => {
    const { ptyId, relPath } = fields(args, ['ptyId', 'relPath'])
    return explorer.listProjectDir({ ptyId: terminalId(ptyId), relPath: explorerPath(relPath, 0) })
  })
  invoke(IPC.explorerReadFile, (args) => explorer.readFile({ path: explorerPath(fields(args, ['path']).path) }))
  invoke(IPC.explorerOpenNewSessionAtPath, async (args) => {
    const directory = await explorer.resolveDirectoryForSession(explorerPath(fields(args, ['path']).path))
    if (!canSend()) throw new Error('Unauthorized Workbench request')
    return pty.openNewInDirectory(directory, { requireCanonical: true })
  })
  invoke(IPC.external, async (args) => {
    const value = text(fields(args, ['url']).url, 2048)
    if (/[\u0000-\u0020\u007f]/.test(value)) invalid()
    const url = URL.parse(value)
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password ||
        url.href.length > 2048) invalid()
    try { await shell.openExternal(url.href) } catch { throw new Error('Could not open external link') }
  })

  // Subscriptions are main-to-renderer events, not renderer-invokable handlers.
  cleanup.push(sessions.onChanged(() => send(IPC.sessionChange)))
  cleanup.push(subagents.onChange((runs) => send(IPC.subagentChange, runs)))
  const onOutput = (batch: PtyOutputBatch) => send(IPC.ptyOutput, batch)
  const onExit = (event: PtyExit) => send(IPC.ptyExit, event)
  const onState = (state: PtyTabState) => send(IPC.ptyState, state)
  pty.on('output', onOutput).on('exit', onExit).on('state', onState)
  const onNavigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (event.isMainFrame && !event.isSameDocument) pty.setOutputReady(false)
  }
  contents.on('did-start-navigation', onNavigation)
  cleanup.push(() => {
    contents.off('did-start-navigation', onNavigation)
    pty.off('output', onOutput).off('exit', onExit).off('state', onState)
  })

  return () => {
    if (disposed) return
    disposed = true
    pty.setOutputReady(false)
    for (const remove of cleanup) remove()
  }
}

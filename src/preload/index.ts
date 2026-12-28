import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type PtyExit, type PtyOutput, type PtyTabState, type SubagentRunDto, type WorkbenchApi } from '../shared/protocol'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, wrapped)
  return () => { ipcRenderer.off(channel, wrapped) }
}

type OutputListener = Parameters<WorkbenchApi['pty']['onOutput']>[0]
const outputListeners = new Set<OutputListener>()
const inFlight = new Map<string, number>()
let outputEpoch = 0

async function deliverOutput(_event: IpcRendererEvent, { ptyId, seq, data, snapshot }: PtyOutput & { seq: number }) {
  if (inFlight.get(ptyId) === seq || outputListeners.size === 0) return
  inFlight.set(ptyId, seq)
  const epoch = outputEpoch
  await Promise.allSettled([...outputListeners].map(async (listener) => listener({ ptyId, data, snapshot })))
  if (epoch === outputEpoch && inFlight.get(ptyId) === seq) {
    inFlight.delete(ptyId)
    ipcRenderer.send(IPC.ptyOutputAck, { ptyId, seq })
  }
}

const workbench: WorkbenchApi = {
  browser: request => ipcRenderer.invoke(IPC.browser, request),
  link: request => ipcRenderer.invoke(IPC.link, request),
  menu: request => ipcRenderer.invoke(IPC.menu, request),
  machine: () => ipcRenderer.invoke(IPC.machine),
  recover: () => ipcRenderer.invoke(IPC.recover),
  saveLayout: layout => ipcRenderer.send(IPC.saveLayout, layout),
  showDiagnostics: () => ipcRenderer.invoke(IPC.showDiagnostics),
  getStatus: () => ipcRenderer.invoke(IPC.status),
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    save: (settings) => ipcRenderer.invoke(IPC.settingsSave, settings),
  },
  sessions: {
    history: request => ipcRenderer.invoke(IPC.history, request),
    list: (request) => ipcRenderer.invoke(IPC.sessionList, request),
    search: (request) => ipcRenderer.invoke(IPC.sessionSearch, request),
    onChange: (listener) => subscribe<void>(IPC.sessionChange, listener),
  },
  pty: {
    openShell: request => ipcRenderer.invoke(IPC.openShell, request),
    list: () => ipcRenderer.invoke(IPC.ptyList),
    openSession: (request) => ipcRenderer.invoke(IPC.ptyOpenSession, request),
    openNew: (request) => ipcRenderer.invoke(IPC.ptyOpenNew, request),
    pickAndOpenNew: () => ipcRenderer.invoke(IPC.ptyPickAndOpenNew),
    write: (request) => ipcRenderer.invoke(IPC.ptyWrite, request),
    resize: (request) => ipcRenderer.invoke(IPC.ptyResize, request),
    close: (request) => ipcRenderer.invoke(IPC.ptyClose, request),
    onOutput: (listener) => {
      const first = outputListeners.size === 0
      const callback: OutputListener = (output) => listener(output)
      outputListeners.add(callback)
      if (first) {
        ipcRenderer.on(IPC.ptyOutput, deliverOutput)
        ipcRenderer.send(IPC.ptyOutputReady, true)
      }
      return () => {
        if (outputListeners.delete(callback) && outputListeners.size === 0) {
          outputEpoch++
          inFlight.clear()
          ipcRenderer.off(IPC.ptyOutput, deliverOutput)
          ipcRenderer.send(IPC.ptyOutputReady, false)
        }
      }
    },
    onExit: (listener) => subscribe<PtyExit>(IPC.ptyExit, listener),
    onState: (listener) => subscribe<PtyTabState>(IPC.ptyState, listener),
  },
  subagents: {
    list: () => ipcRenderer.invoke(IPC.subagentList),
    onChange: (listener) => subscribe<SubagentRunDto[]>(IPC.subagentChange, listener),
    tail: (request) => ipcRenderer.invoke(IPC.subagentTail, request),
  },
  explorer: {
    getShortcuts: () => ipcRenderer.invoke(IPC.explorerGetShortcuts),
    listPath: (request) => ipcRenderer.invoke(IPC.explorerListPath, request),
    listProjectDir: (request) => ipcRenderer.invoke(IPC.explorerListProjectDir, request),
    readFile: (request) => ipcRenderer.invoke(IPC.explorerReadFile, request),
    openNewSessionAtPath: (request) => ipcRenderer.invoke(IPC.explorerOpenNewSessionAtPath, request),
  },
  openExternal: (request) => ipcRenderer.invoke(IPC.external, request),
}

contextBridge.exposeInMainWorld('workbench', workbench)

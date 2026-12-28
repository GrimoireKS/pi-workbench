import { dialog, type BrowserWindow } from 'electron'
import type { PtyTabState } from '../shared/protocol'

export function confirmClose(window: BrowserWindow, tabs: PtyTabState[], all: boolean): boolean {
  if (!tabs.length) return true
  const running = tabs.filter(tab => tab.turnStatus === 'running').length
  const unknown = tabs.filter(tab => tab.turnStatus === null).length
  if (!all && !running && !unknown) return true
  const action = all ? '关闭全部终端' : '关闭终端'
  return dialog.showMessageBoxSync(window, {
    type: 'warning', title: 'Pi Workbench', buttons: ['取消', action], defaultId: 0, cancelId: 0,
    message: all ? `确认关闭 ${tabs.length} 个终端？` : running ? '任务正在运行，确认关闭终端？' : '任务状态未知，确认关闭终端？',
    detail: (all ? `运行中 ${running} 个，状态未知 ${unknown} 个。\n` : '') +
      '关闭会中断终端中的任务。进程未能正常退出时将强制终止，未保存的进度可能丢失。',
  }) === 1
}

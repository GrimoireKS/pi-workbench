import { useEffect, useRef, useState } from 'react'
import type { ShellPreset } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { TerminalView } from '../terminal/TerminalView'
import { shortPath } from './presentation'

const labels = {
  pwsh: 'PowerShell 7', powershell: 'Windows PowerShell', 'git-bash': 'Git Bash', cmd: 'CMD',
  bash: 'Bash', zsh: 'Zsh', custom: '自定义 Shell',
}

export function ShellPanel() {
  const shells = useWorkbench(s => s.tabs).filter(t => t.shell)
  const selected = useWorkbench(s => s.shellId)
  const visible = useWorkbench(s => s.rightPanelOpen && s.shellOpen && !s.searchOpen && !s.settingsOpen)
  const cwd = useWorkbench(s => s.directory ?? (s.reading ? s.reader?.cwd : s.tabs.find(t => t.ptyId === s.activePtyId)?.cwd)
    ?? s.projects.find(p => p.projectKey === s.projectKey)?.cwd)
  const [choices, setChoices] = useState<ShellPreset[]>([])
  const [preset, setPreset] = useState<ShellPreset>()
  const [home, setHome] = useState('')
  const previous = useRef(cwd)
  const active = shells.find(t => t.ptyId === selected) ?? shells.findLast(t => t.cwd === cwd) ?? (!cwd ? shells.at(-1) : undefined)
  const { openShell, closeTab } = useWorkbench.getState()
  useEffect(() => {
    void window.workbench.settings.get().then(({ platform, settings }) => {
      const windows = platform === 'win32'
      const options: ShellPreset[] = windows ? ['powershell', 'pwsh', 'git-bash', 'cmd'] : ['bash', 'zsh']
      if (settings.terminal.customShellPath) options.push('custom')
      setChoices(options)
      setPreset(p => p && options.includes(p) ? p : settings.terminal.mode === 'shell' ?
        settings.terminal.shell : platform === 'darwin' ? 'zsh' : options[0])
    }).catch(() => {})
  }, [visible])
  useEffect(() => {
    if (!cwd && visible) void window.workbench.explorer.getShortcuts().then(s => setHome(s.home)).catch(() => {})
  }, [visible, cwd])
  useEffect(() => {
    if (previous.current === cwd) return
    previous.current = cwd
    const match = useWorkbench.getState().tabs.findLast(t => t.shell && t.cwd === cwd)
    useWorkbench.setState({ shellId: match?.ptyId ?? null })
  }, [cwd])
  const path = cwd || home
  return <section aria-label="独立终端" className="flex h-full min-w-0 flex-col bg-stage text-xs">
    <div className="flex flex-wrap items-center gap-1 border-b border-line bg-surface px-2 py-1">
      <select aria-label="选择 Shell" className="min-w-0 rounded bg-raised p-1" value={preset ?? ''}
        onChange={e => setPreset(e.target.value as ShellPreset)}>
        {choices.map(c => <option key={c} value={c}>{labels[c]}</option>)}
      </select>
      <button className="quiet-button size-6" title={`在 ${path} 打开终端`} aria-label="新建独立终端" disabled={!path || !preset}
        onClick={() => void openShell(path, preset)}>＋</button>
      <span className="min-w-10 flex-1 truncate text-muted" title={path}>{shortPath(path)}</span>
      {active && <button className="quiet-button p-1" onClick={() =>
        document.querySelector(`#terminal-${active.ptyId} .terminal-host`)?.dispatchEvent(new Event('clear-scrollback'))}>清屏</button>}
    </div>
    {shells.length > 0 && <div className="flex items-center gap-1 overflow-x-auto px-1 py-1">
      {shells.map(t => <div key={t.ptyId} className="flex shrink-0 items-center rounded data-[active=true]:bg-selected" data-active={active === t}>
        <button type="button" className="max-w-44 truncate px-2 py-1" id={`tab-${t.ptyId}`} title={t.cwd ?? ''}
          onClick={() => useWorkbench.setState({ shellId: t.ptyId })}>{labels[t.shell!]} · {shortPath(t.cwd ?? '')}</button>
        <button className="quiet-button size-5" title="关闭终端" onClick={() => void closeTab(t.ptyId)}>×</button>
      </div>)}
    </div>}
    {!active && <button className="primary-button mx-auto mt-4" disabled={!path || !preset} onClick={() => void openShell(path, preset)}>启动终端</button>}
    {active?.cwd && cwd && active.cwd !== cwd && <span className="truncate px-2 text-warning" title={active.cwd}>此终端位于 {active.cwd}</span>}
    {active?.exitNotice && <div className="p-1 text-warning">{active.exitNotice}</div>}
    <div className="relative min-h-0 flex-1">
      {shells.map(t => <TerminalView key={t.ptyId} ptyId={t.ptyId} isActive={visible && active === t} focusRequest={0} />)}
    </div>
  </section>
}

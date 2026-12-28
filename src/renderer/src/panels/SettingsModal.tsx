import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { ShellPreset, WorkbenchSettings, WorkbenchSettingsResponse } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'
import { Icon } from './presentation'

const proxyModes = [
  ['inherit', '继承系统 / Shell'],
  ['custom', '自定义代理'],
  ['direct', '直连（清除代理）'],
] as const
const terminalModes = [
  ['direct', '直接启动 Pi（推荐）'],
  ['shell', '通过指定终端 Shell 启动'],
] as const
const windowsShells = [
  ['pwsh', 'PowerShell 7 (pwsh)'],
  ['powershell', 'Windows PowerShell'],
  ['git-bash', 'Git Bash'],
  ['cmd', 'CMD'],
  ['custom', '自定义路径'],
] as const satisfies readonly (readonly [ShellPreset, string])[]
const unixShells = [
  ['zsh', 'zsh'],
  ['bash', 'bash'],
  ['custom', '自定义路径'],
] as const satisfies readonly (readonly [ShellPreset, string])[]

const fieldClass = 'w-full rounded-md border border-line bg-card px-2.5 py-2 text-sm text-ink placeholder:text-muted'
const labelClass = 'grid gap-1.5 text-xs font-medium text-muted'

function ModeOptions<T extends string>({ name, options, value, onChange }: {
  name: string
  options: readonly (readonly [T, string])[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([option, label]) => (
        <label key={option} className="flex items-center gap-2 rounded-lg border border-line bg-card px-2.5 py-2 text-xs has-checked:border-accent/30 has-checked:bg-selected">
          <input type="radio" name={name} value={option} checked={value === option}
            onChange={() => onChange(option)} className="size-3.5 shrink-0 accent-accent" />
          {label}
        </label>
      ))}
    </div>
  )
}

export function SettingsModal() {
  const { setSettingsOpen } = useWorkbench.getState()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [draft, setDraft] = useState<WorkbenchSettingsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const response = await window.workbench.settings.get()
        if (active) setDraft(response)
      } catch {
        if (active) setError('无法加载设置，请关闭后重新打开设置。')
      }
    }
    void load()
    return () => { active = false }
  }, [])

  function updateProxy(patch: Partial<WorkbenchSettings['proxy']>) {
    setError(null)
    setDraft((current) => current && {
      ...current, settings: { ...current.settings, proxy: { ...current.settings.proxy, ...patch } },
    })
  }

  function updateTerminal(patch: Partial<WorkbenchSettings['terminal']>) {
    setError(null)
    setDraft((current) => current && {
      ...current, settings: { ...current.settings, terminal: { ...current.settings.terminal, ...patch } },
    })
  }

  function close() {
    if (!saving) setSettingsOpen(false)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving) return
    setError(null)
    setSaving(true)
    try {
      await window.workbench.settings.save(draft.settings)
      setSettingsOpen(false)
    } catch (cause) {
      const message = cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
        : ''
      setError(message || '无法保存设置，请重试。')
      setSaving(false)
    }
  }

  const windows = draft?.platform === 'win32'
  const shells = windows ? windowsShells : unixShells
  const settings = draft?.settings

  return (
    <dialog ref={dialogRef} aria-labelledby={`${id}-title`} className="search-modal app-no-drag max-w-xl"
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
        <Icon name="settings" className="size-5 text-accent" />
        <h2 id={`${id}-title`} className="flex-1 text-base font-semibold">设置</h2>
        <button type="button" aria-label="关闭设置" title="关闭（Esc）" className="quiet-button size-7 shrink-0"
          disabled={saving} onClick={close}><Icon name="close" /></button>
      </header>

      <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
        <div aria-busy={!settings && !error} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4">
          {settings ? (
            <>
              <fieldset disabled={saving} className="min-w-0 space-y-3 disabled:opacity-60">
                <legend className="mb-2 text-sm font-semibold">网络代理</legend>
                <ModeOptions name="proxy-mode" options={proxyModes} value={settings.proxy.mode}
                  onChange={(mode) => updateProxy({ mode })} />
                {settings.proxy.mode === 'custom' && (
                  <div className="grid gap-3 rounded-lg border border-line bg-surface/60 p-3">
                    <label className={labelClass}>
                      代理地址
                      <input className={fieldClass} value={settings.proxy.url} maxLength={2048}
                        placeholder="http://127.0.0.1:7897" autoComplete="off" spellCheck={false}
                        onChange={(event) => updateProxy({ url: event.target.value })} />
                    </label>
                    <label className={labelClass}>
                      例外列表 (NO_PROXY)
                      <input className={fieldClass} value={settings.proxy.noProxy} maxLength={4096}
                        placeholder="localhost,127.0.0.1,::1" autoComplete="off" spellCheck={false}
                        onChange={(event) => updateProxy({ noProxy: event.target.value })} />
                    </label>
                  </div>
                )}
              </fieldset>

              <fieldset disabled={saving} className="min-w-0 space-y-3 disabled:opacity-60">
                <legend className="mb-2 text-sm font-semibold">终端与启动方式</legend>
                <ModeOptions name="terminal-mode" options={terminalModes} value={settings.terminal.mode}
                  onChange={(mode) => updateTerminal({ mode })} />
                {settings.terminal.mode === 'shell' && (
                  <div className="grid gap-3 rounded-lg border border-line bg-surface/60 p-3">
                    <label className={labelClass}>
                      Shell
                      <select className={fieldClass} value={settings.terminal.shell} onChange={(event) => {
                        const preset = shells.find(([value]) => value === event.target.value)
                        if (preset) updateTerminal({ shell: preset[0] })
                      }}>
                        {shells.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    {settings.terminal.shell === 'custom' && (
                      <label className={labelClass}>
                        自定义 Shell 路径
                        <input className={fieldClass} value={settings.terminal.customShellPath} maxLength={4096}
                          placeholder={windows ? 'C:\\path\\to\\shell.exe' : '/path/to/shell'} autoComplete="off" spellCheck={false}
                          onChange={(event) => updateTerminal({ customShellPath: event.target.value })} />
                      </label>
                    )}
                  </div>
                )}
              </fieldset>
            </>
          ) : !error && <p role="status" className="py-4 text-center text-sm text-muted">正在加载设置…</p>}
        </div>

        {error && <p role="alert" className="shrink-0 border-t border-danger/20 bg-danger/8 px-4 py-2 text-xs wrap-anywhere text-danger">{error}</p>}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-surface/60 px-4 py-2.5">
          <p className="text-xs text-muted">保存后对新打开或新建的 Pi 会话立即生效</p>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="quiet-button min-h-9 px-3 text-xs"
              onClick={() => void window.workbench.showDiagnostics().catch(() => setError('无法定位诊断日志。'))}>
              查看诊断日志
            </button>
            <button type="button" disabled={saving} onClick={close} className="quiet-button min-h-9 px-3 text-xs">取消</button>
            <button type="submit" disabled={!settings || saving} className="primary-button">
              {saving ? '正在保存…' : '保存设置'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}

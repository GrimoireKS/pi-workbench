import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { ShellPreset, WorkbenchSettings, WorkbenchSettingsResponse } from '../../shared/protocol'

const windowsShells: readonly ShellPreset[] = ['pwsh', 'powershell', 'git-bash', 'cmd', 'custom']
const unixShells: readonly ShellPreset[] = ['zsh', 'bash', 'custom']

function defaults(platform: NodeJS.Platform): WorkbenchSettings {
  return {
    proxy: { mode: 'inherit', url: 'http://127.0.0.1:7897', noProxy: 'localhost,127.0.0.1,::1' },
    terminal: { mode: 'direct', shell: platform === 'win32' ? 'pwsh' : 'zsh', customShellPath: '' },
  }
}

function fields(value: unknown, names: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== names.length ||
      !names.every((name) => Object.hasOwn(value, name))) throw new Error('设置格式无效。')
  return value as Record<string, unknown>
}

function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length > max || /[\0\r\n\u2028\u2029]/.test(value)) {
    throw new Error(`${label}必须是单行文本，长度不能超过 ${max} 个字符。`)
  }
  return value
}

export function isAbsoluteWindowsPath(path: string): boolean {
  // A lone leading slash still depends on the current drive. Exclude Win32 device namespaces.
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+)/i.test(path)
}

export function validate(input: unknown, platform: NodeJS.Platform): WorkbenchSettings {
  const value = fields(input, ['proxy', 'terminal'])
  const proxy = fields(value.proxy, ['mode', 'url', 'noProxy'])
  const terminal = fields(value.terminal, ['mode', 'shell', 'customShellPath'])
  const windows = platform === 'win32'
  const url = text(proxy.url, 2048, '代理地址')
  if (proxy.mode !== 'inherit' && proxy.mode !== 'custom' && proxy.mode !== 'direct') throw new Error('代理模式无效。')
  if (proxy.mode === 'custom' && (!/^(https?|socks5h?):\/\//.test(url) || /[\u0000-\u001f\u007f-\u009f]/.test(url) ||
      !URL.parse(url)?.hostname)) throw new Error('请输入有效的 http://、https://、socks5:// 或 socks5h:// 代理地址。')
  if (terminal.mode !== 'direct' && terminal.mode !== 'shell') throw new Error('终端启动方式无效。')
  const shell = (windows ? windowsShells : unixShells).find((preset) => preset === terminal.shell)
  if (!shell) throw new Error('请选择当前平台支持的 Shell。')
  const customShellPath = text(terminal.customShellPath, 4096, '自定义 Shell 路径')
  if (terminal.mode === 'shell' && shell === 'custom' &&
      (windows ? !isAbsoluteWindowsPath(customShellPath) || !/\.exe$/i.test(customShellPath) : !isAbsolute(customShellPath))) {
    throw new Error(windows ? '请输入 Shell 的 .exe 绝对路径。' : '请输入 Shell 的绝对路径。')
  }
  return {
    proxy: { mode: proxy.mode, url, noProxy: text(proxy.noProxy, 4096, 'NO_PROXY 例外列表') },
    terminal: { mode: terminal.mode, shell, customShellPath },
  }
}

export class SettingsStore {
  private writes = Promise.resolve()

  private constructor(private readonly path: string, private settings: WorkbenchSettings) {}

  static async load(userData: string): Promise<SettingsStore> {
    const path = join(userData, 'workbench-settings.json')
    let settings = defaults(process.platform)
    try {
      settings = validate(JSON.parse(await readFile(path, 'utf8')), process.platform)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not load Workbench settings; using defaults.')
    }
    return new SettingsStore(path, settings)
  }

  get(): WorkbenchSettingsResponse {
    return { settings: structuredClone(this.settings), platform: process.platform }
  }

  async save(input: unknown): Promise<WorkbenchSettingsResponse> {
    const settings = validate(input, process.platform)
    const write = this.writes.then(async () => {
      const temporary = `${this.path}.${randomUUID()}.tmp`
      try {
        const file = await open(temporary, 'wx', 0o600)
        try {
          try {
            await file.writeFile(`${JSON.stringify(settings, null, 2)}\n`, 'utf8')
            await file.sync()
          } finally { await file.close() }
          await rename(temporary, this.path)
        } finally { await rm(temporary, { force: true }).catch(() => {}) }
      } catch {
        throw new Error('无法写入设置文件，请检查应用数据目录的权限后重试。')
      }
      this.settings = settings
      return this.get()
    })
    this.writes = write.then(() => {}, () => {})
    return write
  }
}

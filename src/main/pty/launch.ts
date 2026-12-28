import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import type { WorkbenchSettings } from '../../shared/protocol'
import { isAbsoluteWindowsPath } from '../settings/store'

const httpProxy = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']
const allProxy = ['ALL_PROXY', 'all_proxy']
const noProxy = ['NO_PROXY', 'no_proxy']
const proxyUrlVar = 'PI_WORKBENCH_PROXY_URL'
const noProxyVar = 'PI_WORKBENCH_NO_PROXY'

type Proxy = WorkbenchSettings['proxy']
type Launch = { runtime: string; file: string; args: string[] | string; env: NodeJS.ProcessEnv }

function envValue(env: Readonly<NodeJS.ProcessEnv>, name: string): string | undefined {
  return env[name] ?? env[Object.keys(env).find((key) => key.toUpperCase() === name.toUpperCase()) ?? name]
}

function removeEnv(env: NodeJS.ProcessEnv, names: string[], windows: boolean): void {
  if (windows) {
    const upper = new Set(names.map((name) => name.toUpperCase()))
    for (const key of Object.keys(env)) if (upper.has(key.toUpperCase())) delete env[key]
  } else for (const name of names) delete env[name]
}

function proxyEnvironment(base: Readonly<NodeJS.ProcessEnv>, proxy: Proxy, windows: boolean): NodeJS.ProcessEnv {
  const env = { ...base }
  if (proxy.mode === 'inherit') return env
  removeEnv(env, [...httpProxy, ...allProxy, ...(proxy.mode === 'custom' ? noProxy : [])], windows)
  if (proxy.mode === 'custom') {
    for (const key of httpProxy) env[key] = proxy.url
    if (proxy.noProxy.trim()) for (const key of noProxy) env[key] = proxy.noProxy.trim()
  }
  return env
}

export function windowsSystemFile(file: string, env: Readonly<NodeJS.ProcessEnv>): string {
  const root = envValue(env, 'SystemRoot') ?? envValue(env, 'WINDIR') ?? ''
  return win32.join(isAbsoluteWindowsPath(root) ? root : 'C:\\Windows', 'System32', file)
}

async function findExecutable(candidates: string[]): Promise<string | undefined> {
  for (const file of candidates) {
    try {
      if (!(await stat(file)).isFile()) continue
      await access(file, constants.X_OK)
      return file
    } catch { /* Try the next candidate. */ }
  }
}

function inWindowsPath(env: NodeJS.ProcessEnv, file: string): string[] {
  return (envValue(env, 'PATH') ?? '').split(win32.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1')).filter(isAbsoluteWindowsPath)
    .map((directory) => win32.join(directory, file))
}

function inProgramFiles(env: NodeJS.ProcessEnv, file: string): string[] {
  const roots = ['ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)'].map((name) => envValue(env, name) ?? '')
  return [...new Set([...roots, 'C:\\Program Files'].filter(isAbsoluteWindowsPath))].map((root) => win32.join(root, file))
}

// Reapply explicit settings after shell startup files run: a login profile may export its own proxy.
function shellProxy(env: NodeJS.ProcessEnv, proxy: Proxy, windows: boolean, powershell: boolean): string {
  if (proxy.mode === 'inherit') return ''
  if (proxy.mode === 'custom') {
    removeEnv(env, [proxyUrlVar, noProxyVar], windows)
    env[proxyUrlVar] = proxy.url
    env[noProxyVar] = proxy.noProxy.trim()
  }
  const remove = proxy.mode === 'direct' ? [...httpProxy, ...allProxy] :
    [...allProxy, ...(proxy.noProxy.trim() ? [] : noProxy)]
  const keep = proxy.mode === 'custom' ? [...httpProxy, ...(proxy.noProxy.trim() ? noProxy : [])] : []
  const source = (key: string) => noProxy.includes(key) ? noProxyVar : proxyUrlVar
  if (powershell) {
    // Environment keys in PowerShell on Windows are case-insensitive.
    const unique = (keys: string[]) => [...new Set(keys.map((key) => key.toUpperCase()))]
    return unique(remove).map((key) => `$env:${key} = $null; `).join('') +
      unique(keep).map((key) => `$env:${key} = $env:${source(key)}; `).join('') +
      (proxy.mode === 'custom' ? `$env:${proxyUrlVar} = $null; $env:${noProxyVar} = $null; ` : '')
  }
  return `unset ${remove.join(' ')}; ` + (keep.length ?
    `export ${keep.map((key) => `${key}="$${source(key)}"`).join(' ')}; unset ${proxyUrlVar} ${noProxyVar}; ` : '')
}

function windowsShellArgs(
  shell: 'cmd' | 'powershell', command: string[], env: NodeJS.ProcessEnv, proxy: Proxy,
): string | string[] {
  const keys = command.map((_, index) => `PI_WORKBENCH_ARG_${index}`)
  removeEnv(env, keys, true)
  for (const [index, value] of command.entries()) env[keys[index]] = value
  if (shell === 'cmd') {
    // /s strips the outer quotes. The inner quotes protect metacharacters; %VAR% substitution
    // is not recursive (no CALL) and /v:off prevents delayed expansion of literal exclamation marks.
    // Windows file paths cannot contain quotes; reject any such argument rather than interpolating it.
    if (command.some((value) => !value || /["\u0000-\u001f]/.test(value))) throw new Error('Unsupported CMD argument')
    for (let i = 1; i < command.length; i++) env[keys[i]] = command[i].replace(/\\+$/, '$&$&')
    // node-pty's Windows raw command-line form is required for cmd's non-CRT /c parsing.
    return `/d /v:off /s /c "${keys.map((key) => `"%${key}%"`).join(' ')}"`
  }
  // PowerShell parses only this fixed script; paths and arguments are read as values, never as source.
  const refs = keys.map((key) => `$env:${key}`)
  return ['-NoLogo', '-Command', shellProxy(env, proxy, true, true) +
    `$pi = ${refs[0]}; $piArgs = @(${refs.slice(1).join(', ')}); ` +
    refs.map((ref) => `${ref} = $null; `).join('') + '& $pi @piArgs; exit $LASTEXITCODE']
}

async function resolveShell(terminal: WorkbenchSettings['terminal'], env: NodeJS.ProcessEnv, windows: boolean) {
  let shell: string | undefined
  let style: 'cmd' | 'powershell' | 'posix' = 'posix'
  switch (terminal.shell) {
    case 'cmd':
      shell = windowsSystemFile('cmd.exe', env)
      style = 'cmd'
      break
    case 'pwsh':
      shell = await findExecutable([...inWindowsPath(env, 'pwsh.exe'), ...inProgramFiles(env, 'PowerShell\\7\\pwsh.exe')])
      style = 'powershell'
      break
    case 'powershell':
      shell = windowsSystemFile('WindowsPowerShell\\v1.0\\powershell.exe', env)
      style = 'powershell'
      break
    case 'git-bash': {
      const wsl = windowsSystemFile('bash.exe', env).toLowerCase()
      shell = await findExecutable([...inProgramFiles(env, 'Git\\bin\\bash.exe'),
        ...inWindowsPath(env, 'bash.exe').filter((path) => path.toLowerCase() !== wsl)])
      break
    }
    case 'zsh': shell = '/bin/zsh'; break
    case 'bash': shell = '/bin/bash'; break
    case 'custom':
      shell = await findExecutable([terminal.customShellPath])
      if (windows && shell) {
        const name = win32.basename(shell).toLowerCase()
        if (name === 'cmd.exe') style = 'cmd'
        if (name === 'pwsh.exe' || name === 'powershell.exe') style = 'powershell'
      }
      break
  }
  if (!shell) throw new Error('Configured Shell executable was not found')
  return { shell, style }
}

export async function interactiveShell(base: Readonly<NodeJS.ProcessEnv>, settings: WorkbenchSettings): Promise<Launch> {
  const windows = process.platform === 'win32'
  const env = proxyEnvironment(base, settings.proxy, windows)
  removeEnv(env, ['ELECTRON_RUN_AS_NODE', 'PI_WORKBENCH_PTY_ID', 'PI_WORKBENCH_SIGNAL_FILE'], windows)
  const { shell, style } = await resolveShell(settings.terminal, env, windows)
  if (settings.terminal.shell === 'git-bash') env.CHERE_INVOKING = '1'
  return { file: shell, runtime: settings.terminal.shell, env,
    args: style === 'powershell' ? ['-NoLogo'] : style === 'cmd' ? ['/D'] :
      settings.terminal.shell === 'custom' ? [] : ['-il'] }
}

export async function resolvePtyLaunch(
  piPath: string, args: string[], baseEnv: Readonly<NodeJS.ProcessEnv>, settings: WorkbenchSettings,
): Promise<Launch> {
  const windows = process.platform === 'win32'
  const { terminal, proxy } = settings
  const env = proxyEnvironment(baseEnv, proxy, windows)
  // Give ConPTY a visible Pi caret to track for IME placement. Explicit
  // Pi settings and user-provided environment values take precedence.
  if (windows && envValue(env, 'PI_HARDWARE_CURSOR') === undefined) env.PI_HARDWARE_CURSOR = '1'
  const npmCli = windows && /\.js$/i.test(piPath)
  // Resolve Node independently of the shell. Do not search the project's cwd.
  const node = npmCli ? await findExecutable([
    ...inWindowsPath(env, 'node.exe'), ...inProgramFiles(env, 'nodejs\\node.exe'),
  ]) : undefined
  const file = npmCli ? node ?? process.execPath : piPath
  const runtime = !npmCli ? 'Pi' : node ? 'Node.js' : 'Electron (Node mode)'
  const piArgs = npmCli ? [piPath, ...args] : args
  if (npmCli) {
    removeEnv(env, ['ELECTRON_RUN_AS_NODE'], true)
    if (!node) env.ELECTRON_RUN_AS_NODE = '1'
  }
  if (terminal.mode === 'direct') return { runtime, file, args: piArgs, env }

  const { shell, style } = await resolveShell(terminal, env, windows)
  if (style !== 'posix') return { runtime, file: shell, args: windowsShellArgs(style, [file, ...piArgs], env, proxy), env }

  if (windows) {
    // Git Bash uses slash-separated executable paths; let the native Pi process receive the original argv.
    removeEnv(env, ['MSYS2_ARG_CONV_EXCL'], true)
    env.MSYS2_ARG_CONV_EXCL = '*'
  }
  return {
    runtime, file: shell, env,
    args: [terminal.shell === 'zsh' ? '-ilc' : '-lc', shellProxy(env, proxy, windows, false) + 'exec "$@"',
      '_', windows ? file.replaceAll('\\', '/') : file, ...piArgs],
  }
}

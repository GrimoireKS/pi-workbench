import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

const TIMEOUT_MS = 3_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

export interface LoginEnvironment {
  env: Readonly<NodeJS.ProcessEnv>
  piPath: string | null
  source: 'shell' | 'fallback'
}

export function parseShellEnvironment(
  output: Buffer,
  start: Buffer,
  end: Buffer,
): NodeJS.ProcessEnv {
  const first = output.indexOf(start)
  const last = first === -1 ? -1 : output.indexOf(end, first + start.length)
  if (last === -1) throw new Error('Missing shell environment markers')

  const payload = output.subarray(first + start.length, last)
  if (payload.length === 0 || payload.at(-1) !== 0) throw new Error('Invalid shell environment')

  const env: NodeJS.ProcessEnv = Object.create(null)
  for (const entry of payload.subarray(0, -1).toString('utf8').split('\0')) {
    const separator = entry.indexOf('=')
    if (separator < 1) throw new Error('Invalid shell environment entry')
    env[entry.slice(0, separator)] = entry.slice(separator + 1)
  }
  return env
}

function collectShellEnvironment(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const token = randomUUID()
  const start = `PI_WORKBENCH_START_${token}`
  const end = `PI_WORKBENCH_END_${token}`
  const script = `builtin printf '\\000%s\\000' '${start}'; ` +
    `/usr/bin/env -0 && builtin printf '\\000%s\\000' '${end}'`

  return new Promise((resolve, reject) => {
    const child = spawn('/bin/zsh', ['-ilc', script], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const chunks: Buffer[] = []
    let length = 0
    let done = false
    const timer = setTimeout(stop, TIMEOUT_MS)

    function fail(error: Error): void {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(error)
    }

    function stop(): void {
      if (done) return
      // Kill this shell's process group as startup scripts can leave stdout open in children.
      if (child.pid !== undefined) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* Already exited. */ }
      }
      child.stdout.destroy()
      fail(new Error('Shell environment collection exceeded its time or output limit'))
    }

    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > MAX_OUTPUT_BYTES) stop()
      else chunks.push(chunk)
    })
    child.stdout.on('error', fail)
    child.on('error', fail)
    child.on('close', (code) => {
      if (done) return
      if (code !== 0) return fail(new Error('Login shell failed'))
      try {
        const parsed = parseShellEnvironment(Buffer.concat(chunks, length),
          Buffer.from(`\0${start}\0`), Buffer.from(`\0${end}\0`))
        done = true
        clearTimeout(timer)
        resolve(parsed)
      } catch (error) {
        fail(error as Error)
      }
    })
  })
}

async function findPi(pathValue: string | undefined): Promise<string | null> {
  // Do not select executables from cwd-dependent PATH entries.
  for (const directory of pathValue?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue
    const candidate = join(directory, process.platform === 'win32' ? 'pi.exe' : 'pi')
    try {
      if (!(await stat(candidate)).isFile()) continue
      await access(candidate, constants.X_OK)
      return candidate
    } catch { /* Try the next PATH entry. */ }
  }
  return null
}

let cached: Promise<LoginEnvironment> | undefined

export function getLoginEnvironment(): Promise<LoginEnvironment> {
  return cached ??= (async () => {
    const fallback = { ...process.env }
    let env = fallback
    let source: LoginEnvironment['source'] = 'fallback'
    if (process.platform === 'win32') {
      const path = process.env.PATH?.split(delimiter)
        .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1')).join(delimiter)
      let piPath = await findPi(path)
      if (!piPath) {
        // npm global installs use a .cmd shim. Launch its JS entry directly without a shell.
        for (const dir of path?.split(delimiter) ?? []) {
          if (!isAbsolute(dir)) continue
          for (const entry of ['dist/bundle/cli.js', 'dist/cli.js']) {
            const file = join(dir, 'node_modules/@earendil-works/pi-coding-agent', entry)
            if (await stat(file).then(s => s.isFile(), () => false)) { piPath = file; break }
          }
          if (piPath) break
        }
      }
      return Object.freeze({ env: Object.freeze(env), piPath, source })
    }
    try {
      env = await collectShellEnvironment(fallback)
      source = 'shell'
    } catch { /* Do not log shell output or environment values. */ }
    return Object.freeze({ env: Object.freeze(env), piPath: await findPi(env.PATH), source })
  })()
}

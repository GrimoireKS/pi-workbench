import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import ts from 'typescript'

const require = createRequire(import.meta.url)
// Compile the same TypeScript modules as the app, substituting only process/UI boundaries.
function load(name, mocks = {}, host = process, clock = performance) {
  const file = new URL('../src/main/' + name + '.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8").replaceAll("import.meta.dirname", "'.'"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  })
  const exports = {}
  const resolve = id => mocks[id] ?? (id.startsWith('node:') ? require(id) : null)
  new Function('exports', 'require', 'process', 'performance', outputText)(exports, resolve, host, clock)
  return exports
}
const { Terminal } = require('@xterm/headless')
const screenModule = load('pty/screen', {
  '@xterm/headless': { default: require('@xterm/headless') },
  '@xterm/addon-serialize': { default: require('@xterm/addon-serialize') },
})
const diagnostics = load('diagnostics')
const launch = load('pty/launch', { '../settings/store': load('settings/store') })
const paths = load('sessions/paths')
const session = { path: 'session.jsonl', sessionId: 'one', cwd: 'project' }
const key = paths.makeKey('session', session.path)

function fixture(stopGroup) {
  const terminals = []
  const { PtyManager } = load('pty/manager', {
    './screen': screenModule, './stop': { stopGroup }, './launch': launch,
    '../diagnostics': diagnostics, '../sessions/paths': paths,
    'node-pty': { spawn() {
      const term = {
        pid: 9999, onData() { return { dispose() {} } },
        onExit(fn) { this.exit = fn; return { dispose() {} } },
      }
      terminals.push(term)
      return term
    } },
  })
  const manager = new PtyManager({ allocate() {}, forget() {}, async cleanup() {}, async dispose() {} }, {
    sessions: { async resolveSession(k) { assert.equal(k, key); return session } },
    environment: { piPath: 'pi.exe', env: {} }, bridgePath: 'bridge.ts',
    settings: { get: () => ({ settings: { terminal: { mode: 'direct' }, proxy: { mode: 'inherit' } } }) },
  })
  manager.validSessionPath = async path => path
  manager.workingDirectory = async cwd => cwd
  return { manager, terminals, open: () => manager.openSession(key) }
}

test('late layout events during and after close never resize the PTY or allow input', async () => {
  const gate = Promise.withResolvers()
  const { manager, terminals, open } = fixture(() => gate.promise)
  const { ptyId } = await open()
  const sizes = []
  terminals[0].resize = (...size) => sizes.push(size)
  manager.resize(ptyId, 100, 30)
  const closing = manager.close(ptyId)
  manager.resize(ptyId, 101, 31)
  assert.throws(() => manager.write(ptyId, 'x'), /unavailable/)
  gate.resolve()
  await closing
  manager.resize(ptyId, 102, 32)
  assert.throws(() => manager.write(ptyId, 'x'), /unavailable/)
  assert.deepEqual(sizes, [[100, 30]])
})

for (const bound of [false, true]) {
  test('reopen waits and concurrent requests share one writer, bound=' + bound, async () => {
    const gate = Promise.withResolvers()
    const { manager, terminals, open } = fixture(() => gate.promise)
    const { ptyId } = await open()
    if (bound) manager.applySnapshot({ ptyId, seq: 1, sessionId: 'one', sessionFile: session.path, turnStatus: 'running' })
    const close = manager.close(ptyId)
    const opens = Promise.all([open(), open()])
    await tick()
    assert.equal(terminals.length, 1)
    terminals[0].exit({ exitCode: 0 })
    gate.resolve()
    await close
    const [a, b] = await opens
    assert.equal(terminals.length, 2)
    assert.equal(a.ptyId, b.ptyId)
    assert.notEqual(a.ptyId, ptyId)
  })
}

test('failed termination preserves ownership and permits retry', async () => {
  let fail = true
  const { manager, open, terminals } = fixture(async () => { if (fail) throw Error('busy') })
  const { ptyId } = await open()
  const closing = manager.close(ptyId)
  manager.applySnapshot({ ptyId, seq: 1, sessionId: 'one', sessionFile: session.path, turnStatus: 'running' })
  await assert.rejects(closing)
  assert.equal(manager.ptyForSession('one'), ptyId)
  await assert.rejects(manager.stopAll())
  assert.equal((await open()).ptyId, ptyId)
  assert.equal(terminals.length, 1)
  fail = false
  await manager.stopAll()
  assert.equal(manager.list().length, 0)
  await assert.rejects(open())
})

test('default cancellation protects running and unreported tasks, including window close', () => {
  let answer = 0
  const { confirmClose } = load('close-confirmation', { electron: { dialog: {
    showMessageBoxSync(_, opts) { assert.equal(opts.cancelId, 0); assert.equal(opts.defaultId, 0); return answer },
  } } })
  for (const turnStatus of ['running', null]) assert.equal(confirmClose({}, [{ turnStatus }], false), false)
  assert.equal(confirmClose({}, [{ turnStatus: 'idle' }], false), true)
  assert.equal(confirmClose({}, [{ turnStatus: 'idle' }], true), false)
  answer = 1
  assert.equal(confirmClose({}, [{ turnStatus: 'running' }], true), true)
})

test('Windows tries non-forced termination first, then verifies actual exit', async () => {
  let time = 0
  const calls = []
  const { stopGroup } = load('pty/stop', {
    '../diagnostics': diagnostics, './launch': launch,
    'node:timers/promises': { setTimeout: async ms => { time += ms } },
    'node:child_process': { execFile(_, args, opts, done) { calls.push(args); done(null) } },
  }, { platform: 'win32', env: {}, pid: 55, kill() { return true } }, { now: () => time })
  let disposed = 0
  const terminal = { pid: 3456, kill() {}, _agent: { _conoutSocketWorker: { dispose() { disposed++ } } } }
  await assert.rejects(stopGroup(terminal, () => false), /confirm/)
  assert.deepEqual(calls.map(a => a.includes('/F')), [false, true])
  assert.equal(disposed, 0)
  calls.length = 0
  await stopGroup(terminal, () => calls.length === 1)
  assert.equal(calls.length, 1)
  assert.equal(disposed, 1)
})

test('second instance quits before opening a window or session index', () => {
  let quits = 0
  const app = { requestSingleInstanceLock: () => false, quit() { quits++ } }
  load('index', { electron: { app } })
  assert.equal(quits, 1)
})

test('diagnostics rotate and flush in order', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const d = load('diagnostics')
  const file = join(dir, 'workbench.log')
  writeFileSync(file, Buffer.alloc(1024 * 1024))
  d.startDiagnostics(dir, '0.2.2')
  d.record('closing', { pid: 42 })
  await d.flushDiagnostics()
  assert.equal(readFileSync(file + '.1').length, 1024 * 1024)
  assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).event), ['startup', 'closing'])
})

test('native process exits after a close request', { timeout: 20000 }, async t => {
  const { stopGroup } = load('pty/stop', { './launch': launch, '../diagnostics': diagnostics })
  const args = ['-e', 'console.log("ready"); setInterval(()=>{},1000)']
  const ready = Promise.withResolvers()
  const exited = Promise.withResolvers()
  let terminal
  if (process.platform === 'win32') {
    terminal = require('node-pty').spawn(process.execPath, args, { cwd: process.cwd(), env: process.env })
    terminal.onData(() => ready.resolve())
    terminal.onExit(() => exited.resolve())
  } else {
    terminal = require('node:child_process').spawn(process.execPath, args, { detached: true })
    terminal.stdout.once('data', () => ready.resolve())
    terminal.once('exit', () => exited.resolve())
  }
  let done = false
  exited.promise.then(() => { done = true; ready.reject(Error('early exit')) })
  t.after(() => { if (!done) terminal.kill() })
  await ready.promise
  await stopGroup(terminal, () => done)
  await exited.promise
  assert.throws(() => process.kill(terminal.pid, 0), { code: 'ESRCH' })
})

function screenFixture(t) {
  const packets = [], replies = [], pauses = []
  const screen = new screenModule.TerminalScreen('one', {
    output: packet => packets.push(packet),
    throttle: paused => pauses.push(paused),
    reply: data => replies.push(data),
    drained() {},
  })
  t.after(() => screen.dispose())
  return { screen, packets, replies, pauses }
}

async function until(check) {
  const end = performance.now() + 5000
  while (!check()) {
    assert(performance.now() < end, 'timed out waiting for terminal parser')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function restoreScreen(t, packet) {
  const term = new Terminal({ ...packet.snapshot, allowProposedApi: true, scrollback: 2000 })
  t.after(() => term.dispose())
  await new Promise(resolve => term.write(packet.data, resolve))
  return term.buffer.active
}

test('reconnect restores cursor, color and size, ignores stale ACK and sends subsequent data once', async t => {
  const { screen, packets, replies } = screenFixture(t)
  screen.connect(true)
  screen.connect(false)
  screen.resize(95, 31)
  screen.write('\x1b[32mgreen\x1b[0m\x1b[6n')
  await until(() => replies.length)
  assert.deepEqual(replies, ['\x1b[1;6R'])
  screen.connect(true)
  await until(() => packets.length === 2)
  const [old, current] = packets
  assert.deepEqual(current.snapshot, { cols: 95, rows: 31 })
  const buffer = await restoreScreen(t, current)
  assert.equal(buffer.cursorX, 5)
  assert.equal(buffer.getLine(0).translateToString(true), 'green')
  assert.equal(buffer.getLine(0).getCell(0).getFgColor(), 2)
  screen.write(' next')
  screen.acknowledge(old.seq)
  assert.equal(packets.length, 2)
  screen.acknowledge(current.seq)
  await until(() => packets.length === 3)
  assert.equal(packets[2].data, ' next')
  assert.equal(packets[2].snapshot, undefined)
  screen.acknowledge(packets[2].seq)
  assert(screen.idle)
})

test('slow renderer cannot stall PTY parsing and receives a bounded replacement snapshot', async t => {
  const { screen, packets, pauses } = screenFixture(t)
  screen.connect(true)
  screen.write('discard-first\r\n' + 'abcdefghij\r\n'.repeat(25000) + 'tail')
  await until(() => pauses.length === 2)
  assert.deepEqual(pauses, [true, false])
  assert.equal(packets.length, 1)
  screen.acknowledge(packets[0].seq)
  assert.equal(packets.length, 2)
  assert(packets[1].snapshot)
  assert(!packets[1].data.includes('discard-first'))
  const buffer = await restoreScreen(t, packets[1])
  assert.equal(buffer.length, 2024)
  assert.equal(buffer.getLine(buffer.baseY + buffer.cursorY).translateToString(true), 'tail')
})

test('sidebar lists all folders and scopes sorting, filtering and cursors to one folder', () => {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(':memory:')
  const sorting = load('../shared/sorting')
  const { createSessionList } = load('sessions/list', {
    '../../shared/sorting': sorting, './paths': paths, './schema': load('sessions/schema'),
  })
  db.exec(`CREATE TABLE sessions (
    path TEXT PRIMARY KEY, cwd TEXT, title TEXT, mtime REAL, timestamp TEXT, message_count INTEGER, session_id TEXT, cwd_exists INTEGER DEFAULT 1
  )`)
  const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, 1)')
  const alpha = 'C:\\repo\\Alpha'
  const zeta = '/repo/zeta'
  assert.equal(sorting.shortPath(alpha), 'Alpha')
  assert(!sorting.isListOrder({ project: 'constructor', session: 'title' }))
  for (let i = 0; i < 105; i++) {
    insert.run('s' + i, zeta, i === 104 ? 'A Match' : 'B', 5, '2026-02-03', i, String(i))
  }
  insert.run('s105', alpha, 'Match Y', 10, '2026-03-01', 1, '105')
  insert.run('s106', alpha, 'Match Z', 20, '2026-01-01', 8, '106')
  const list = createSessionList(db)
  const home = list({ filter: '' })
  assert.deepEqual(home.projects.map(p => [p.cwd, p.total, p.latestMtime]), [[alpha, 2, 20], [zeta, 105, 5]])
  assert.deepEqual(home.sessions, [])
  assert.equal(home.nextCursor, null)
  const [a, z] = home.projects.map(p => p.projectKey)
  const order = { project: 'count', session: 'messages' }
  assert.equal(list({ order, filter: '' }).projects[0].cwd, zeta)
  const first = (projectKey, session, filter = '') =>
    list({ projectKey, filter, order: { project: 'name', session } }).sessions[0]
  assert.equal(first(a, 'created').sessionId, '105')
  assert.equal(first(a, 'oldest').sessionId, '106')
  assert.equal(first(z, 'messages').sessionId, '104')
  assert.equal(first(z, 'title').title, 'A Match')
  assert.equal(first(z, 'title', 'Match Y'), undefined)
  assert.deepEqual(list({ projectKey: paths.makeKey('project', 'gone'), filter: '' }).sessions, [])
  assert.equal(list({ projectKey: a, filter: 'Match Y' }).projects[0].latestMtime, 20)
  for (const session of Object.keys(sorting.sessionOrders)) {
    const request = { filter: '', order: { project: 'name', session }, projectKey: z }
    const page = list(request)
    const cursor = page.nextCursor
    assert(cursor)
    assert.equal(page.sessions.length, 100)
    assert.throws(() => list({ ...request, cursor, projectKey: a }), /cursor/)
    assert.throws(() => list({ ...request, cursor, filter: 'changed' }), /cursor/)
    assert.throws(() => list({ ...request, cursor, order: { project: 'name', session: session === 'updated' ? 'title' : 'updated' } }), /cursor/)
    const next = list({ ...request, cursor })
    assert.equal(next.nextCursor, null)
    assert.equal(next.sessions.length, 5)
    const rows = [...page.sessions, ...next.sessions]
    assert.equal(new Set(rows.map(s => s.sessionId)).size, 105)
    assert(rows.every(row => row.cwd === zeta))
  }
  db.close()
})

test('Windows Pi cursor default respects user overrides and leaves the parent environment unchanged', async () => {
  const { resolvePtyLaunch } = load('pty/launch', { '../settings/store': load('settings/store') }, { platform: 'win32' })
  const settings = { terminal: { mode: 'direct' }, proxy: { mode: 'inherit' } }
  const parent = Object.freeze({})
  const direct = await resolvePtyLaunch('pi.exe', [], parent, settings)
  assert.equal(direct.env.PI_HARDWARE_CURSOR, '1')
  assert.equal(parent.PI_HARDWARE_CURSOR, undefined)
  const shell = { ...settings, terminal: { mode: 'shell', shell: 'powershell' } }
  const explicit = await resolvePtyLaunch('pi.exe', [], { PI_HARDWARE_CURSOR: '0' }, shell)
  assert.equal(explicit.env.PI_HARDWARE_CURSOR, '0')
})

test('Windows explorer lists logical drives, refreshes and expands home shortcuts with Windows separators', async () => {
  const win32 = require('node:path').win32
  const home = 'C:\\Users\\alice'
  const host = { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }
  let output = 'D:\\\r\nC:\\\r\nd:\\\r\nE:\\\r\nnot-a-drive\r\n'
  const drives = load('explorer/drives', {
    '../pty/launch': launch,
    'node:child_process': { execFile(file, args, options, callback) {
      assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      assert.equal(options.windowsHide, true)
      assert(args.includes('-NoProfile'))
      callback(output ? null : Error('unavailable'), output)
    } },
  }, host)
  const { ExplorerService } = load('explorer/service', {
    './drives': drives, 'node:path': win32, 'node:os': { homedir: () => home },
    '../fs-boundary': { resolveWorkingDirectory: async path => path },
  }, host)
  const explorer = new ExplorerService({})
  const first = await explorer.getShortcuts()
  assert.deepEqual(first.drives, ['C:\\', 'D:\\', 'E:\\'])
  assert.deepEqual(first.shortcuts.map(s => s.path), [home, home + '\\Documents\\projects', home + '\\Documents', home + '\\Desktop'])
  assert.equal(await explorer.resolveDirectoryForSession('D:\\work'), 'D:\\work')
  output = 'C:\\\r\nF:\\\r\n'
  assert.deepEqual((await explorer.getShortcuts()).drives, ['C:\\', 'F:\\'])
  output = ''
  assert.deepEqual(await drives.windowsDrives('D:\\user'), ['C:\\', 'D:\\'])
})

if (process.platform === 'win32') {
  test('native drive enumeration includes Windows and the checkout volume', async () => {
    const { windowsDrives } = load('explorer/drives', { '../pty/launch': launch })
    const drives = await windowsDrives(require('node:os').homedir())
    for (const path of [process.env.SystemRoot, process.cwd()]) {
      assert(drives.includes(require('node:path').parse(path).root.toUpperCase()), path)
    }
    console.log('Windows drive roots:', drives.join(' '))
  })
}

test('interactive Windows presets launch without Pi or inherited bridge flags', async () => {
  const { interactiveShell } = load('pty/launch', {
    '../settings/store': load('settings/store'),
    'node:fs/promises': { stat: async () => ({ isFile: () => true }), access: async () => {} },
  }, { platform: 'win32' })
  const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ELECTRON_RUN_AS_NODE: '1',
    PI_WORKBENCH_PTY_ID: 'old', PI_WORKBENCH_SIGNAL_FILE: 'old' }
  for (const [shell, exe] of Object.entries({ powershell: 'powershell.exe', cmd: 'cmd.exe', pwsh: 'pwsh.exe', 'git-bash': 'bash.exe' })) {
    const result = await interactiveShell(env, { terminal: { shell }, proxy: { mode: 'inherit' } })
    assert(result.file.endsWith('\\' + exe))
    assert(!result.args.includes('-Command') && !result.args.includes('-lc'))
    assert.equal(result.env.ELECTRON_RUN_AS_NODE, undefined)
    assert.equal(result.env.PI_WORKBENCH_PTY_ID, undefined)
    assert.equal(result.env.PI_WORKBENCH_SIGNAL_FILE, undefined)
    if (shell === 'git-bash') assert.equal(result.env.CHERE_INVOKING, '1')
  }
})

test('read-only history pages past the search index limit and invalidates on append', async t => {
  const fs = require('node:fs')
  const boundary = load('fs-boundary')
  const { history } = load('sessions/history', {
    '../fs-boundary': boundary, './parser': load('sessions/parser', { '../fs-boundary': boundary }), './paths': paths,
  })
  const root = fs.realpathSync.native(mkdtempSync(join(tmpdir(), 'history-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, '--project--')
  fs.mkdirSync(folder)
  const path = join(folder, 'example.jsonl')
  const row = i => JSON.stringify({ type: 'message', id: String(i), parentId: i ? String(i - 1) : null,
    message: { role: 'assistant', content: 'message-' + i } }) + '\n'
  writeFileSync(path, '{"type":"session","id":"one"}\n' + Array.from({ length: 542 }, (_, i) => row(i)).join(''))
  const read = (page, query = '') => history(root, { path, sessionId: 'one' }, { page, branch: '', query })
  assert.equal((await read(0)).items.length, 40)
  assert.equal((await read(-1)).items.at(-1).text, 'message-541')
  assert.equal((await read(0, 'message-0')).total, 1)
  fs.appendFileSync(path, row(542))
  assert.equal((await read(-1)).total, 543)
  await assert.rejects(history(root, { path, sessionId: 'changed' }, { page: 0, query: '', branch: '' }))
})

test('macOS waits out a zombie group but never treats a permission denial as proof of exit', async () => {
  let time = 0
  let persistent = false
  const calls = []
  const host = {
    platform: 'darwin', pid: 123,
    kill(pid, signal) {
      assert.equal(pid, -3456)
      calls.push(signal)
      if (!persistent && signal === 'SIGTERM') return true
      const code = persistent || time < 100 ? 'EPERM' : 'ESRCH'
      throw Object.assign(new Error(code), { code })
    },
  }
  const { stopGroup } = load('pty/stop', {
    './launch': launch, '../diagnostics': diagnostics,
    'node:timers/promises': { setTimeout: async ms => { time += ms } },
  }, host, { now: () => time })
  await stopGroup({ pid: 3456 }, () => true)
  assert.deepEqual(calls, ['SIGTERM', 0, 0, 0])
  persistent = true
  await assert.rejects(stopGroup({ pid: 3456 }, () => true), { code: 'EPERM' })
  assert(!calls.includes('SIGKILL'))
})

test('session watcher recognizes Windows and POSIX project paths without accepting unrelated files', () => {
  const { win32, posix } = require('node:path')
  for (const path of [win32, posix]) {
    const { isIndexChange } = load('sessions/paths', { 'node:path': path })
    const root = path.resolve(path === win32 ? 'D:/sessions' : '/sessions')
    const project = path.join(root, '--project--')
    assert(isIndexChange(root, root))
    assert(isIndexChange(root, project))
    assert(isIndexChange(root, path.join(project, 'session.jsonl')))
    assert(!isIndexChange(root, path.join(project, 'temporary.txt')))
    assert(!isIndexChange(root, path.join(root, 'other', 'session.jsonl')))
    assert(!isIndexChange(root, path.join(root, '..', '--other--', 'session.jsonl')))
  }
})

test('Windows serializes tree shutdowns and waits for the ConPTY worker to drain', async () => {
  const pending = []
  const finished = new Set()
  const { stopGroup } = load('pty/stop', {
    '../diagnostics': diagnostics, './launch': launch,
    'node:child_process': { execFile(_, args, opts, done) {
      const pid = Number(args[1])
      pending.push(() => { finished.add(pid); done(null) })
    } },
  }, { platform: 'win32', env: {}, pid: 55, kill() { return true } })
  const worker = { threadId: 9 }
  const first = { pid: 3456, _agent: { _conoutSocketWorker: { _worker: worker, dispose() {} } } }
  let drained = false
  const closing = stopGroup(first, () => finished.has(3456)).then(() => { drained = true })
  const next = stopGroup({ pid: 3457 }, () => finished.has(3457))
  await tick()
  assert.equal(pending.length, 1)
  pending.shift()()
  await tick()
  assert.equal(pending.length, 1)
  pending.shift()()
  await next
  assert(!drained)
  worker.threadId = -1
  await closing
  assert(drained)
})

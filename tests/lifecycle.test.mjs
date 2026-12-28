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
const diagnostics = load('diagnostics')
const launch = load('pty/launch', { '../settings/store': load('settings/store') })
const paths = load('sessions/paths')
const session = { path: 'session.jsonl', sessionId: 'one', cwd: 'project' }
const key = paths.makeKey('session', session.path)

function fixture(stopGroup) {
  const terminals = []
  const { PtyManager } = load('pty/manager', {
    './stop': { stopGroup }, './launch': launch, '../diagnostics': diagnostics, '../sessions/paths': paths,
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

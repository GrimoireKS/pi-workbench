// Run against built production entry points. No test-only IPC or crash hook in the app.
const { app, BrowserWindow, dialog } = require('electron')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve, delimiter } = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')
const root = resolve(__dirname, '..')
// Match fs.promises.realpath in the application, including expanded Windows 8.3 aliases.
const parent = process.env.WORKBENCH_TEST_PARENT
const tmp = fs.realpathSync.native(fs.mkdtempSync(join(parent || tmpdir(), 'workbench-crash-')))
// Inspect xterm's DOM rows instead of GPU pixels in this integration test.
app.commandLine.appendSwitch('disable-webgl')
const dir = join(tmp, 'project')
const runDir = join(tmp, 'agents', 'async-subagent-runs', 'run-1')
fs.mkdirSync(runDir, { recursive: true })
fs.mkdirSync(join(dir, 'nested'), { recursive: true })
fs.writeFileSync(join(dir, 'nested', 'preview.txt'), 'PREVIEW-CONTENT')
const bin = join(tmp, 'bin')
for (const d of [dir, bin, join(tmp, 'agent', 'sessions'), join(tmp, 'profile')]) fs.mkdirSync(d, { recursive: true })
app.setPath('userData', join(tmp, 'profile'))
app.setPath('sessionData', join(tmp, 'profile'))
app.getAppPath = () => root
// Isolated profile per test. Some CI environments forbid Unix singleton sockets.
if (process.env.TEST_NO_SINGLETON === '1') app.requestSingleInstanceLock = () => true
delete process.env.ELECTRON_RENDERER_URL
Object.assign(process.env, {
  HOME: tmp, ZDOTDIR: tmp, PI_CODING_AGENT_DIR: join(tmp, 'agent'),
  PI_SUBAGENTS_TEMP_ROOT: join(tmp, 'agents'), PATH: bin + delimiter + process.env.PATH,
})
const fixture = join(__dirname, 'terminal-fixture.cjs')
const realPi = process.env.PI_TEST_CLI
const interaction = !realPi && process.env.TEST_INPUT === '1' ? require('./interaction.cjs') : null
interaction?.seedSessions(tmp)
interaction?.seedPreview(dir)
if (realPi && process.platform === 'win32') throw Error('PI_TEST_CLI requires a POSIX test host')
if (process.platform === 'win32') {
  const dest = join(bin, 'node_modules/@earendil-works/pi-coding-agent/dist')
  fs.mkdirSync(dest, { recursive: true })
  fs.copyFileSync(fixture, join(dest, 'cli.js'))
  // Only our isolated fixture can be discovered by the launcher.
  process.env.PATH = [bin, require('node:path').dirname(process.env.npm_node_execpath || 'C:\\Program Files\\nodejs\\node.exe'),
    join(process.env.SystemRoot, 'System32')].join(delimiter)
} else {
  fs.writeFileSync(join(tmp, '.zlogin'), 'export PATH="$HOME/bin:$PATH"\n')
  const launcher = realPi
    ? '#!/bin/sh\necho $$ > pi.pid\nexec node "$PI_TEST_CLI" --offline --no-extensions --no-tools --no-mcp --no-skills --no-context-files --no-session "$@"\n'
    : '#!/usr/bin/env node\n' + fs.readFileSync(fixture, 'utf8')
  fs.writeFileSync(join(bin, 'pi'), launcher, { mode: 0o755 })
}
const read = name => {
  try { return fs.readFileSync(join(dir, name), 'utf8') } catch { return '' }
}
const starts = () => new Map(read('starts').trim().split('\n').filter(Boolean).map(row => row.split(' ')))
const windowNow = () => BrowserWindow.getAllWindows()[0]
const run = js => windowNow().webContents.executeJavaScript(js)
const poll = async (fn, label, timeout = 15000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await wait(60)
  }
  throw Error('Timed out: ' + label)
}
const listing = () => run('window.workbench.pty.list()')
const selected = () => run('document.querySelector(".terminal-tabs [aria-selected=true]")?.id')
const hosts = n => run(`document.querySelectorAll('.terminal-host[data-restored=true]').length === ${n}`)
const output = id => run(`document.querySelector('#terminal-${id} .xterm-rows')?.textContent?.replaceAll('\\u00a0',' ')`)
const alive = pid => { try { process.kill(Number(pid), 0); return true } catch { return false } }
let allowClose = false
dialog.showMessageBoxSync = (_win, opts) => {
  if (opts.type !== 'warning') throw Error(opts.message)
  return allowClose ? 1 : 0
}
app.on('web-contents-created', (_, wc) => {
  wc.on('console-message', details => {
    if (details.level === 'error') console.error('UI:', details.message)
  })
})
async function crash(fallback = false, whileOffline = async () => {}) {
  const wc = windowNow().webContents
  const old = wc.getOSProcessId()
  const gone = once(wc, 'render-process-gone')
  const loaded = once(wc, 'did-finish-load')
  wc.forcefullyCrashRenderer()
  await gone
  await whileOffline()
  await loaded
  assert.notEqual(wc.getOSProcessId(), old)
  if (fallback) {
    assert(wc.getURL().startsWith('data:'))
    const retry = once(wc, 'did-finish-load')
    await run('document.querySelector("a").click()')
    await retry
  }
}
async function main() {
  await import(pathToFileURL(join(root, 'out/main/index.js')).href)
  await app.whenReady()
  await poll(() => windowNow() && run('!!document.querySelector(".terminal-empty")'), 'boot')
  const status = await run('window.workbench.getStatus()')
  assert(status.bridgeAvailable && status.piAvailable, JSON.stringify(status))
  if (realPi) {
    await run('window.workbench.explorer.openNewSessionAtPath({path:' + JSON.stringify(dir) + '})')
    await poll(async () => (await listing())[0]?.sessionId && await hosts(1), 'Pi bridge')
    const [original] = await listing()
    const pid = read('pi.pid').trim()
    assert(Number(pid) > 1)
    const id = original.ptyId
    const type = async key => {
      await run(`document.querySelector('#terminal-${id} textarea').focus()`)
      windowNow().webContents.sendInputEvent({ type: 'char', keyCode: key })
    }
    await type('q')
    await poll(async () => (await output(id))?.includes('q'), 'Pi input before crash')
    await crash()
    await poll(() => hosts(1), 'Pi reconnect')
    assert.equal((await listing())[0].sessionId, original.sessionId)
    assert.equal((await listing())[0].ptyId, id)
    assert(alive(pid))
    assert.equal(read('pi.pid').trim(), pid)
    await type('z')
    await poll(async () => (await output(id))?.includes('qz'), 'Pi retained partially typed input')
    console.log('PASS offline Pi, bridge session, PID, partially typed input')
    return shutdown([pid])
  }
  await interaction?.checkSidebar(run, poll, tmp)
  if (interaction) await require('./tools.cjs').checkTools({ run, poll, windowNow })
  for (let n = 0; n < 6; n++) {
    await run('window.workbench.explorer.openNewSessionAtPath({path:' + JSON.stringify(dir) + '})')
  }
  await poll(async () => starts().size === 6 && await hosts(6) && (await listing()).every(t => t.turnStatus === 'running'), 'six live terminals')
  const ids = (await listing()).map(t => t.ptyId)
  const original = starts()
  const [burst, active, , , , end] = ids
  await run(`document.getElementById('tab-${active}').click()`)
  await poll(async () => (await output(active))?.includes('PID-' + original.get(active)), 'initial screen')
  await run(`const field = document.querySelector('#sidebar-sessions input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'keep-this');
    field.dispatchEvent(new Event('input',{bubbles:true}));`)
  await poll(async () => (await run('window.workbench.recover()')).layout.includes('keep-this'), 'saved selection')
  const agent = state => fs.writeFileSync(join(runDir, 'status.json'),
    JSON.stringify({ runId: 'run-1', sessionId: active, state, name: 'observer-test' }))
  agent('running')
  await poll(() => run(`window.workbench.subagents.list().then(items => items.some(x => x.ptyId === '${active}' && x.status === 'running'))`), 'subagent running')
  const clickFile = async name => {
    const selector = '#inspector-files button[title=' + JSON.stringify(join(dir, name)) + ']'
    await poll(() => run('!!document.querySelector(' + JSON.stringify(selector) + ')'), name)
    await run('document.querySelector(' + JSON.stringify(selector) + ').click()')
  }
  if (interaction) await require('./tools.cjs').checkClick({ run, poll, windowNow, active })
  await interaction?.checkPreview(run, poll, clickFile)
  await clickFile('nested')
  await clickFile(join('nested', 'preview.txt'))
  const preview = () => run('document.querySelector("#file-preview")?.textContent.includes("PREVIEW-CONTENT")')
  await poll(preview, 'initial preview')
  const panelWidth = () => run('document.querySelector("#right-inspector").getBoundingClientRect().width')
  const savedWidth = await panelWidth()
  let shellId
  if (interaction) {
    await run(`document.querySelector('[title="切换下方终端"]').click()`)
    const launch = 'button[aria-label="新建独立终端"]'
    await poll(() => run(`document.querySelector('${launch}')?.disabled === false`), 'shell picker')
    await run(`document.querySelector('${launch}').click()`)
    await poll(async () => (await listing()).some(t => t.shell) && await hosts(7), 'independent shell')
    const shell = (await listing()).find(t => t.shell)
    shellId = shell.ptyId
    assert.equal(shell.shell, process.platform === 'win32' ? 'powershell' : process.platform === 'darwin' ? 'zsh' : 'bash')
    assert.equal(shell.cwd, dir)
    assert.equal(shell.sessionId, null)
    assert.equal(await selected(), 'tab-' + active)
    await poll(() => run(`document.querySelector('#terminal-${shellId} .terminal-host').clientHeight > 78`), 'shell split height')
    await poll(async () => (await output(shellId))?.trim(), 'interactive prompt')
    await run(`window.workbench.pty.write({ptyId:'${shellId}', data:'echo inspector-ok\\r'})`)
    await poll(async () => (await output(shellId))?.includes('inspector-ok'), 'interactive echo')
    const link = target => run(`window.workbench.link({ptyId:'${active}', target:${JSON.stringify(target)}})`)
    const location = await link('nested/preview.txt:1:3')
    assert.equal(location.path, join(dir, 'nested', 'preview.txt'))
    assert.equal(location.column, 3)
    assert((await link('nested')).directory)
    await assert.rejects(link('../agent'))
  }
  const before = Number(read(active + '.heartbeat'))
  await crash()
  await poll(() => hosts(shellId ? 7 : 6), 'first reconnect')
  if (shellId) {
    await poll(async () => (await output(shellId))?.includes('inspector-ok'), 'shell restored')
    allowClose = true
    assert(await run(`window.workbench.pty.close({ptyId:'${shellId}'})`))
    allowClose = false
    await poll(() => hosts(6), 'shell closed')
    if (process.env.TEST_ALL_SHELLS === '1') {
      allowClose = true
      try { await require('./tools.cjs').checkShells({ run, poll, listing, output, hosts, read, dir }) }
      finally { allowClose = false }
    }
    await run(`document.querySelector('[title="切换下方终端"]').click()`)
    console.log('PASS shell split, project paths, independent shell and crash recovery')
  }
  if (interaction) {
    await poll(() => run("document.querySelector('#projects-heading')?.textContent.endsWith('Alpha')"), 'restored project')
    assert.equal(await run('document.querySelector("select[aria-label=会话排序]").value'), 'title')
  }
  assert.equal(await selected(), 'tab-' + active)
  assert.equal(await run('document.querySelector("#sidebar-sessions input").value'), 'keep-this')
  assert((await output(active)).includes('PID-' + original.get(active)))
  assert.equal(read(active + '.input'), '')
  await poll(preview, 'preview restoration')
  await poll(async () => Math.abs(await panelWidth() - savedWidth) < 2, 'panel width')
  await poll(() => run(`!!document.querySelector('#inspector-files button[aria-expanded=true]')`), 'expanded tree')
  await crash(false, async () => {
    agent('completed')
    fs.writeFileSync(join(dir, burst + '.flood'), '1')
    fs.writeFileSync(join(dir, end + '.end'), '1')
    await poll(() => read(burst + '.drained'), 'offline PTY drain', 1900)
  })
  await poll(() => hosts(6), 'second reconnect')
  await poll(async () => (await listing()).find(t => t.ptyId === end)?.exitNotice?.includes('7'), 'offline exit')
  await poll(async () => (await output(burst))?.includes('FLOOD-DONE'), 'large output')
  await poll(async () => (await output(end))?.includes('FINAL-MARKER'), 'final screen rendered')
  await poll(() => run(`window.workbench.subagents.list().then(items => items.some(x => x.ptyId === '${active}' && x.status === 'completed'))`), 'subagent completed')
  assert(Number(read(active + '.heartbeat')) > before)
  console.log('PASS preview, expanded project tree, subagent status while disconnected')
  console.log('PASS offline 1.58 MB, final screen, PID, selection, search')
  const count = Number(process.env.CRASH_CYCLES || 20)
  assert(Number.isSafeInteger(count) && count >= 4)
  const baseline = process.memoryUsage().rss
  const listeners = windowNow().webContents.listenerCount('render-process-gone')
  for (let cycle = 3; cycle <= count; cycle++) {
    await crash(cycle % 4 === 0)
    await poll(() => hosts(6), 'reattach ' + cycle)
    assert.equal(await run('document.documentElement.dataset.safeMode'), 'true')
    assert.deepEqual((await listing()).map(t => t.ptyId), ids)
    assert.equal(await selected(), 'tab-' + active)
    assert.equal(windowNow().webContents.listenerCount('render-process-gone'), listeners)
    assert(process.memoryUsage().rss - baseline < 128 * 1024 * 1024, 'main process RSS growth exceeded 128 MiB')
    for (const id of ids.slice(0, 5)) assert(alive(original.get(id)))
    if (cycle % 4 === 0) console.log('PASS cycle', cycle, 'main RSS MiB', Math.round(process.memoryUsage().rss / 1048576))
  }
  assert.equal(read('starts').trim().split('\n').length, 6)
  assert.equal(read(active + '.input'), '')
  const win = windowNow()
  win.focus()
  await run(`document.querySelector('#terminal-${active} textarea').focus()`)
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'k' })
  await poll(() => read(active + '.input') === 'k', 'keyboard')
  await run(`document.querySelector('#terminal-${active} textarea').dispatchEvent(new ClipboardEvent('paste', {
    clipboardData: (()=>{ const dt=new DataTransfer();dt.setData('text/plain','paste');return dt })(),bubbles:true,cancelable:true}))`)
  await poll(() => read(active + '.input') === 'kpaste', 'paste')
  await interaction?.checkInput({
    wc: win.webContents, run, poll, id: active, readInput: () => read(active + '.input'),
  })
  const width = read(active + '.width')
  win.setSize(980, 650)
  await poll(() => read(active + '.width') !== width, 'resize')
  const next = once(app, 'browser-window-created')
  win.destroy()
  await next
  await poll(() => hosts(6), 'window replacement')
  assert.equal(await selected(), 'tab-' + active)
  assert.deepEqual(starts(), original)
  await poll(async () => (await output(end))?.includes('FINAL-MARKER'), 'final screen rendered')
  assert(await run("window.workbench.pty.close({ptyId:'" + end + "'})"))
  await poll(async () => (await listing()).length === 5 && await hosts(5), 'dismiss ended tab')
  console.log('PASS input, paste, resize, replacement window')
  return shutdown([...original.values()])
}
async function shutdown(pids) {
  windowNow().close()
  await wait(100)
  assert(windowNow())
  allowClose = true
  const closed = once(windowNow(), 'closed')
  windowNow().close()
  await closed
  assert(pids.every(pid => !alive(pid)), 'orphaned child')
  if (parent) fs.writeFileSync(join(parent, 'passed'), 'ok')
  console.log('PASS explicit close, no surviving children')
  if (process.platform === 'darwin') app.quit()
}
const watchdog = setTimeout(() => fail(Error('recovery test timeout')), 150000)
async function fail(error) {
  console.error(error)
  process.exitCode = 1
  setTimeout(() => app.exit(1), 2000)
  try {
    console.error('UI', await run('document.body.innerText.slice(0,500)'))
    console.error('Terminal snapshots', await run(`[...document.querySelectorAll('.terminal-shell')].map(el => ({
      id: el.id, active: el.getAttribute('aria-hidden') === 'false',
      rows: el.querySelectorAll('.xterm-rows > div').length, canvas: !!el.querySelector('canvas'),
      text: el.querySelector('.xterm-rows')?.textContent.slice(0, 100),
    }))`))
  } catch {}
  try { console.error(fs.readFileSync(join(tmp,'profile','workbench.log'),'utf8').slice(-1200)) } catch {}
  allowClose = true
  app.on('before-quit', event => event.preventDefault())
  windowNow()?.close()
}
app.on('quit', () => {
  clearTimeout(watchdog)
  if (!parent) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 2 })
})
process.on('uncaughtException', error => {
  console.error('Uncaught exception in Electron recovery test', error)
  app.exit(1)
})
process.on('unhandledRejection', fail)
main().catch(fail)

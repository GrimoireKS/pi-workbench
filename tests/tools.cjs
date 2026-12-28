const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')

exports.checkTools = async ({ run, poll, windowNow }) => {
  const tab = id => run(`document.querySelector('#inspector-tab-${id}').click()`)
  await tab('machine')
  await poll(() => run("document.querySelector('#inspector-machine')?.textContent.includes('内存')"), 'system metrics')
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Workbench local test</title>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await tab('browser')
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    await poll(() => run("!!document.querySelector('input[aria-label=网址]')"), 'address bar')
    await run(`(() => {
      const el = document.querySelector('input[aria-label=网址]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '${url}')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await run("document.querySelector('input[aria-label=网址]').form.requestSubmit()")
    const child = () => windowNow().contentView.children.find(v => v.webContents?.getURL() === url)
    await poll(() => child()?.webContents.getTitle() === 'Workbench local test', 'isolated browser')
    const view = child()
    assert(await view.webContents.executeJavaScript("!window.workbench && typeof require === 'undefined'"))
    assert.notEqual(view.webContents.session, windowNow().webContents.session)
    await assert.rejects(run(`window.workbench.browser({action:'go', url:'file:///test'})`))
    await tab('files')
    await poll(() => !view.getVisible(), 'browser hidden')
    console.log('PASS machine metrics and isolated local browser')
  } finally { server.close() }
}

exports.checkClick = async ({ run, poll, windowNow, active }) => {
  const wc = windowNow().webContents
  wc.focus()
  const point = await run(`(() => {
    const row = document.querySelector('#terminal-${active} .xterm-rows > div:nth-child(2)')
    const range = document.createRange()
    range.selectNodeContents(row)
    const rect = range.getBoundingClientRect()
    return { x: Math.round(rect.left + 12), y: Math.round(rect.top + rect.height / 2) }
  })()`)
  const modifiers = [process.platform === 'darwin' ? 'meta' : 'control']
  wc.sendInputEvent({ type: 'mouseMove', modifiers, ...point })
  await new Promise(resolve => setTimeout(resolve, 180))
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'left', clickCount: 1, modifiers, ...point })
  await poll(() => run(`!!document.querySelector('#file-preview .linked-line[data-line="2"]')`), 'terminal path click', 3500)
  console.log('PASS terminal click opens project file on target line')
}

// Exercise actual installed shells via the picker. A marker file proves the command
// ran in the project directory even when a PTY echoes input before the shell starts.
exports.checkShells = async ({ run, poll, listing, output, hosts, read, dir }) => {
  const presets = process.platform === 'win32' ? ['powershell', 'pwsh', 'git-bash', 'cmd'] :
    process.platform === 'darwin' ? ['zsh', 'bash'] : ['bash']
  for (const shell of presets) {
    await run(`(() => {
      const picker = document.querySelector('select[aria-label="选择 Shell"]')
      picker.value = '${shell}'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await run(`document.querySelector('button[aria-label="新建独立终端"]').click()`)
    await poll(async () => (await listing()).some(t => t.shell === shell) && await hosts(7), shell + ' launched')
    const tab = (await listing()).find(t => t.shell === shell)
    assert.equal(tab.cwd, dir)
    assert.equal(tab.sessionId, null)
    const { ptyId } = tab
    await poll(async () => (await output(ptyId))?.trim(), shell + ' prompt')
    const marker = 'shell-' + shell + '.txt'
    const data = 'echo workbench > ' + marker + '\r'
    await run(`window.workbench.pty.write(${JSON.stringify({ ptyId, data })})`)
    // Windows PowerShell redirects output in UTF-16LE, unlike PowerShell 7.
    await poll(() => read(marker).replaceAll('\0', '').includes('workbench'), shell + ' command in project')
    assert(await run(`window.workbench.pty.close({ptyId:'${ptyId}'})`))
    await poll(() => hosts(6), shell + ' closed')
    console.log('PASS native project shell', shell)
  }
}

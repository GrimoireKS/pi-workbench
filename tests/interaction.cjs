const assert = require('node:assert/strict')
const { clipboard } = require('electron')
const { setTimeout: wait } = require('node:timers/promises')

async function checkInput({ wc, run, poll, id, readInput }) {
  wc.focus()
  const root = `#terminal-${id}`
  await run(`document.querySelector('${root} textarea').focus()`)
  const geometry = () => run(`(() => {
    const shell = document.querySelector('${root}')
    const screen = shell.querySelector('.xterm-screen').getBoundingClientRect()
    const area = shell.querySelector('textarea').getBoundingClientRect()
    const view = shell.querySelector('.composition-view')
    const rect = view.getBoundingClientRect()
    return { left: screen.left, scroll: shell.scrollLeft, x: area.x, y: area.y,
      visible: rect.width > 0 && rect.height > 0 && rect.left >= screen.left - 1 &&
        rect.right <= screen.right + 1 && rect.top >= screen.top - 1 && rect.bottom <= screen.bottom + 1,
      text: view.textContent }
  })()`)
  const before = await geometry()
  const original = readInput()
  wc.debugger.attach()
  try {
    for (const text of ['nihao', 'nihao'.repeat(48), 'nihao']) {
      await wc.debugger.sendCommand('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await wait(65)
      const g = await geometry()
      assert(g.visible && g.text === text, JSON.stringify(g))
      assert.equal(g.scroll, 0)
      assert.equal(g.left, before.left)
      assert(Math.abs(g.x - before.x) < 2 && Math.abs(g.y - before.y) < 2)
      assert.equal(readInput(), original)
    }
    await wc.debugger.sendCommand('Input.insertText', { text: '你好' })
    await poll(() => readInput() === original + '你好', 'single IME commit')
  } finally { wc.debugger.detach() }
  console.log('PASS Chromium composition, fixed cursor anchor, no horizontal drift, Chinese commit')

  // Drag real xterm cells, then use native keyboard events and the system clipboard.
  const row = await run(`(() => {
    const row = document.querySelector('${root} .xterm-rows > div')
    const range = document.createRange()
    range.selectNodeContents(row)
    const r = range.getBoundingClientRect()
    return { x: Math.round(r.left + 1), y: Math.round(r.top + r.height / 2),
      w: r.width / row.textContent.length, text: row.textContent.trim() }
  })()`)
  assert(row.text.startsWith('PID-'), JSON.stringify(row))
  const key = modifiers => {
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'C', modifiers })
  }
  const select = async n => {
    const { x, y, w } = row
    const end = Math.round(x + n * w)
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x, y })
    wc.sendInputEvent({ type: 'mouseMove', modifiers: ['leftButtonDown'], x: end, y })
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: end, y })
    await poll(() => run(`!!document.querySelector('${root} button[aria-label="复制终端选区"]')`), 'selection')
  }
  const expectCopy = (text, label) => poll(async () => (await clipboard.readText()) === text, label, 3000)
  if (process.platform === 'darwin') {
    await select(2)
    key(['meta'])
    await expectCopy('PI', 'Command+C clipboard')
    await select(3)
    wc.copy()
    await expectCopy('PID', 'native macOS Copy action')
  }
  await select(4)
  key(['control'])
  await expectCopy('PID-', 'Ctrl+C clipboard')
  await select(3)
  key(['control', 'shift'])
  await expectCopy('PID', 'Ctrl+Shift+C clipboard')
  await select(2)
  await run(`document.querySelector('${root} button[aria-label="复制终端选区"]').click()`)
  await expectCopy('PI', 'copy button')
  await select(4)
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'right', clickCount: 1, x: row.x, y: row.y })
  await expectCopy('PID-', 'right-click copy')
  assert.equal(readInput(), original + '你好')
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'left', clickCount: 1, x: row.x, y: row.y })
  key(['control'])
  await poll(() => readInput() === original + '你好\x03', 'Ctrl+C still interrupts')
  console.log('PASS xterm mouse selection, clipboard shortcuts, button, right-click, Ctrl+C without selection')
}


function seedSessions(tmp) {
  const fs = require('node:fs')
  const { join } = require('node:path')
  for (const [name, count] of [['Alpha', 2], ['Zeta', 103]]) {
    const cwd = join(tmp, name)
    const folder = join(tmp, 'agent', 'sessions', '--' + name + '--')
    fs.mkdirSync(cwd)
    fs.mkdirSync(folder)
    for (let i = 0; i < count; i++) {
      const file = join(folder, i + '.jsonl')
      const timestamp = new Date(Date.UTC(2025, 0, i + 1)).toISOString()
      const rows = [
        { type: 'session', cwd, id: name + i, timestamp },
        { type: 'session_info', name: name + '-' + String(i).padStart(3, '0') },
      ]
      if (name === 'Alpha' && i === 0) rows.push(
        { type: 'message', id: 'a', message: { role: 'user', content: 'read-only $a^2$' } },
        { type: 'message', id: 'b', parentId: 'a', message: { role: 'assistant', content: 'other-branch' } },
        { type: 'message', id: 'c', parentId: 'a', message: { role: 'assistant', content: [
          { type: 'text', text: 'latest-branch' }, { type: 'thinking', thinking: 'example detail' },
        ] } })
      if (i === 1) rows.push({ type: 'message', message: { role: 'user', content: 'hello' } })
      fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      const time = Date.UTC(name === 'Alpha' ? 2026 : 2025, 0, i + 1) / 1000
      fs.utimesSync(file, time, time)
    }
  }
}

async function checkSidebar(run, poll, tmp) {
  const first = title => poll(() => run(`document.querySelector('.session-row span span')?.textContent === '${title}'`), title)
  const set = (label, value) => run(`(() => {
    const field = document.querySelector('select[aria-label="${label}排序"]')
    field.value = '${value}'
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  const choose = name => run(`[...document.querySelectorAll('.project-row')].find(b => b.title.endsWith('${name}')).click()`)
  const enter = value => run(`(() => {
    const el = document.querySelector('#sidebar-sessions input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, '${value}')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  const click = label => run(`[...document.querySelectorAll('#sidebar-sessions button')].find(el => el.textContent === '${label}').click()`)
  const home = name => poll(() => run(`document.querySelectorAll('.project-row').length === 2 &&
    document.querySelector('.project-row').title.endsWith('${name}') && !document.querySelector('.session-row')`), name)
  await home('Alpha')
  assert(await run(`[...document.querySelectorAll('.project-row')].every(b => b.textContent.includes(b.title) && b.querySelector('time'))`))
  assert(await run(`[...document.querySelectorAll('#sidebar-sessions .project-new')].every(el => !el.textContent && el.title && el.ariaLabel)`))
  assert(!await run(`/全部展开|全部收起|还原/.test(document.querySelector('#sidebar-sessions').textContent)`))
  await set('项目', 'count')
  await home('Zeta')
  assert.equal(await run(`document.querySelector('.project-row time').dateTime`), new Date(Date.UTC(2025, 0, 103)).toISOString())
  // Exercise a second real index scan after the initial cache has been populated.
  const changed = require('node:path').join(tmp, 'agent', 'sessions', '--Zeta--', '102.jsonl')
  const updated = new Date(Date.UTC(2026, 1, 2))
  require('node:fs').appendFileSync(changed, JSON.stringify({ type: 'session_info', name: 'Zeta-102' }) + '\n')
  require('node:fs').utimesSync(changed, updated, updated)
  await poll(() => run(`document.querySelector('.project-row time')?.dateTime === '${updated.toISOString()}'`), 'live folder time')
  console.log('PASS live index rescan after updating a session')
  await enter('zet')
  await poll(() => run("document.querySelectorAll('.project-row').length === 1"), 'path filter')
  await choose('Zeta')
  await first('Zeta-102')
  await set('会话', 'messages')
  await first('Zeta-001')
  await set('会话', 'title')
  await first('Zeta-000')
  await click('加载更多会话')
  await poll(() => run(`document.querySelectorAll('.session-row').length === 103 &&
    [...document.querySelectorAll('.session-row')].every(el => el.textContent.includes('Zeta-'))`), 'folder pagination')
  await enter('Zeta-102')
  await first('Zeta-102')
  await click('返回全部项目')
  await poll(() => run("document.querySelector('#sidebar-sessions input').value === 'zet' && document.querySelectorAll('.project-row').length === 1"), 'restore path filter')
  await enter('')
  await set('项目', 'name')
  await home('Alpha')
  await choose('Alpha')
  await first('Alpha-000')
  assert.equal(await run("document.querySelectorAll('.session-row').length"), 2)
  const { Menu, shell } = require('electron')
  const popup = Menu.prototype.popup, showItem = shell.showItemInFolder
  let revealed
  let action = '定位 Pi 会话文件'
  const contextMenu = () => run(`document.querySelector('.session-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))`)
  try {
    Menu.prototype.popup = function (options) {
      assert(this.items.some(item => item.label === '恢复会话'))
      const item = this.items.find(item => item.label === action)
      item.click({}, undefined, undefined)
      options.callback()
    }
    shell.showItemInFolder = path => { revealed = path }
    await contextMenu()
    await poll(() => revealed, 'session context menu')
    assert.equal(revealed, require('node:path').join(tmp, 'agent', 'sessions', '--Alpha--', '0.jsonl'))
    for (const [label, expected] of [
      ['复制会话路径', revealed], ['复制会话 ID', 'Alpha0'], ['复制项目路径', require('node:path').join(tmp, 'Alpha')],
    ]) {
      action = label
      await contextMenu()
      await poll(async () => (await clipboard.readText()) === expected, label, 3000)
    }
    console.log('PASS session context menu targets the indexed JSONL file and copies paths and ID')
  } finally {
    Menu.prototype.popup = popup
    shell.showItemInFolder = showItem
  }
  await run("document.querySelector('.session-row').click()")
  await poll(() => run(`!!document.querySelector('[aria-label=会话浏览] .katex')`), 'read-only math')
  assert.equal(await run('window.workbench.pty.list().then(t => t.length)'), 0)
  assert(await run(`document.querySelector('[aria-label=会话浏览]').textContent.includes('latest-branch') &&
    !document.querySelector('[aria-label=会话浏览] .relative').textContent.includes('other-branch')`))
  await run(`(() => { const branches = document.querySelector('[aria-label=会话分支]')
    branches.value = 'b'; branches.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await poll(() => run(`document.querySelector('[aria-label=会话浏览] .relative').textContent.includes('other-branch')`), 'branch selection')
  await run("document.querySelector('[aria-label=关闭浏览]').click()")
  console.log('PASS read-only history, branch selection and KaTeX without starting Pi')
  console.log('PASS folders, timestamps, path filter, session drill-down, paging, ordering and back')
}

const source = 'const value = "' + '长字符xx'.repeat(100) + '";\n// <img src=x onerror=alert(1)>\n'
function seedPreview(dir) {
  const { writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  writeFileSync(join(dir, 'sample.ts'), source)
  writeFileSync(join(dir, 'sample.md'), [
    'Inline $x^2$ and code `$x$`', '', '$$', 'x^2 + y^2 = z^2', '$$', '',
    '# 中文标题', '', '| A | B |', '|---|---|', '| 1 | 2 |', '', '- [x] 完成', '',
    '```python', 'def test():', '    return "' + 'abc'.repeat(150) + '"', '```', '',
    '<script>window.injected=true</script>', '', '[危险](javascript:alert(1))',
  ].join('\n'))
}
async function checkPreview(run, poll, clickFile) {
  const click = label => run(`[...document.querySelectorAll('#file-preview button')].find(el => el.textContent === '${label}').click()`)
  const wrap = () => run(`(() => {
    const view = document.querySelector('[aria-label="文件源码"]')
    return view.scrollWidth <= view.clientWidth + 1
  })()`)
  await clickFile('sample.ts')
  await poll(() => run(`!!document.querySelector('.source-line .hljs-keyword')`), 'TypeScript highlight')
  assert.equal(await run("document.querySelector('.source-code').textContent"), source)
  assert.equal(await run("document.querySelectorAll('.source-line').length"), 3)
  assert(!await run("!!document.querySelector('.source-line img')"))
  assert(await wrap())
  await click('自动换行')
  await poll(async () => !await wrap(), 'unwrapped source')
  await click('复制全文')
  // Windows clipboard text uses CRLF even when the original document uses LF.
  // All other characters, including trailing whitespace, must be identical.
  await poll(async () => {
    const text = await run('navigator.clipboard.readText()')
    return (process.platform === 'win32' ? text.replaceAll('\r\n', '\n') : text) === source
  }, 'copy original text')
  await click('自动换行')
  await poll(wrap, 'wrap again')
  await clickFile('sample.md')
  await poll(() => run(`!!document.querySelector('.markdown-preview pre .hljs-keyword')`), 'Python fence')
  assert(await run(`document.querySelector('.markdown-preview h1').textContent === '中文标题' &&
    !!document.querySelector('.markdown-preview td') && !!document.querySelector('.markdown-preview input:checked:disabled') &&
    !document.querySelector('.markdown-preview :is(script, a)') && !window.injected`))
  assert(await run(`[...document.querySelectorAll('.markdown-preview pre')].every(el => el.scrollWidth <= el.clientWidth + 1)`))
  await poll(() => run(`document.querySelectorAll('.markdown-preview .katex').length === 2 &&
    !!document.querySelector('.katex-display') && document.querySelector('.markdown-preview p code').textContent === '$x$'`), 'inline/display math')
  await click('源码')
  await poll(() => run(`!!document.querySelector('.source-code .hljs-section')`), 'Markdown source')
  await click('预览')
  await poll(() => run(`!!document.querySelector('.markdown-preview h1')`), 'Markdown preview')
  console.log('PASS safe syntax colors, soft wrap, line numbers, copy, Markdown table, tasks and fenced code')
}
module.exports = { checkInput, checkSidebar, seedSessions, seedPreview, checkPreview }

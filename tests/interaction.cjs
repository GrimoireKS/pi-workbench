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
  await select(4)
  key(['control'])
  await poll(async () => await clipboard.readText() === 'PID-', 'Ctrl+C clipboard', 3000)
  await select(3)
  key(['control', 'shift'])
  await poll(async () => await clipboard.readText() === 'PID', 'Ctrl+Shift+C clipboard', 3000)
  await select(2)
  await run(`document.querySelector('${root} button[aria-label="复制终端选区"]').click()`)
  await poll(async () => await clipboard.readText() === 'PI', 'copy button', 3000)
  await select(4)
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, button: 'right', clickCount: 1, x: row.x, y: row.y })
  await poll(async () => await clipboard.readText() === 'PID-', 'right-click copy', 3000)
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
      if (i === 1) rows.push({ type: 'message', message: { role: 'user', content: 'hello' } })
      fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      const time = Date.UTC(name === 'Alpha' ? 2026 : 2025, 0, i + 1) / 1000
      fs.utimesSync(file, time, time)
    }
  }
}

async function checkSidebar(run, poll) {
  const first = title => poll(() => run(`document.querySelector('.session-row span span')?.textContent === '${title}'`), title)
  const set = (label, value) => run(`(() => {
    const field = document.querySelector('select[aria-label="${label}排序"]')
    field.value = '${value}'
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await first('Alpha-001')
  await set('项目', 'count')
  await first('Zeta-102')
  await set('会话', 'messages')
  await first('Zeta-001')
  await set('会话', 'title')
  await first('Zeta-000')
  const latest = () => run(`document.querySelector('#sidebar-sessions section time').dateTime`)
  // The newest session sorts onto the second page.
  assert.equal(await latest(), new Date(Date.UTC(2025, 0, 103)).toISOString())
  await run(`document.querySelector('#sidebar-sessions section [aria-expanded=true]').click()`)
  assert(await run(`document.querySelector('#sidebar-sessions section time').getBoundingClientRect().width > 0`))
  await run(`document.querySelector('#sidebar-sessions section [aria-expanded=false]').click()`)
  assert(await run('!!document.querySelector("[aria-label=\'103 条会话\']")'))
  const click = label => run(`[...document.querySelectorAll('#sidebar-sessions button')].find(el => el.textContent === '${label}').click()`)
  const view = expected => poll(() => run(`[...document.querySelectorAll('#sidebar-sessions section [aria-expanded]')]
    .map(el => el.ariaExpanded === 'true' ? '1' : '0').join('') === '${expected}'`), 'project expansion ' + expected)
  await click('全部收起')
  await view('0')
  await click('加载更多会话')
  await poll(() => run('document.querySelectorAll(".session-row").length === 105'), 'all sessions')
  assert.equal(await latest(), new Date(Date.UTC(2025, 0, 103)).toISOString())
  await view('00')
  await click('还原')
  await view('11')
  await run(`document.querySelector('#sidebar-sessions section [aria-expanded]').click()`)
  await view('01')
  await click('全部展开')
  await view('11')
  await click('还原')
  await view('01')
  await click('全部收起')
  await view('00')
  await click('全部展开')
  await view('11')
  await run(`document.querySelectorAll('#sidebar-sessions section [aria-expanded]')[1].click()`)
  await view('10')
  await click('还原')
  await view('01')
  assert(await run(`[...document.querySelectorAll('#sidebar-sessions .project-new')].every(el => !el.textContent && el.title && el.ariaLabel)`))
  console.log('PASS latest project time across pages, collapse/expand/restore and icon-only launch')
  await set('项目', 'name')
  await first('Alpha-000')
  console.log('PASS real SQLite index, two independent sort controls and second page')
}
module.exports = { checkInput, checkSidebar, seedSessions }

import type { Terminal } from '@xterm/xterm'

// Keep xterm responsible for committing text. Only position its native IME
// target and preedit layer, including when the cursor is hidden by a TUI.
export function bindComposition(term: Terminal) {
  const input = term.textarea!
  const screen = term.element!.querySelector<HTMLElement>('.xterm-screen')!
  const view = screen.querySelector<HTMLElement>('.composition-view')!
  const helpers = view.parentElement!
  let composing = false
  let start = 0

  function position() {
    if (!composing || !screen.clientWidth || !screen.clientHeight) return
    const { cursorX, cursorY, baseY, viewportY } = term.buffer.active
    const cell = screen.clientWidth / term.cols
    const line = screen.clientHeight / term.rows
    const x = Math.min(cursorX, term.cols - 1) * cell
    const y = Math.min(term.rows - 1, Math.max(0, baseY + cursorY - viewportY)) * line
    helpers.style.setProperty('--ime-x', x + 'px')
    helpers.style.setProperty('--ime-y', y + 'px')
    helpers.style.setProperty('--ime-line', line + 'px')
    // Move only the preedit text at the right edge. The native candidate
    // anchor stays at the original cell, independent of prior textarea text.
    helpers.style.setProperty('--ime-left', Math.max(0, Math.min(x, screen.clientWidth - view.offsetWidth)) + 'px')
    if (view.scrollWidth > view.clientWidth) view.scrollLeft = view.scrollWidth
  }
  function begin() {
    composing = true
    start = input.selectionStart
    helpers.classList.add('ime-active')
    position()
  }
  function update(event: Event) {
    if (!composing) return
    if (event instanceof InputEvent && event.isComposing && !view.textContent) {
      view.textContent = event.data ?? input.value.slice(start, input.selectionEnd)
    }
    position()
  }
  function end() {
    composing = false
    helpers.classList.remove('ime-active')
  }
  input.style.fontFamily = term.options.fontFamily!
  input.style.fontSize = term.options.fontSize + 'px'
  input.addEventListener('compositionstart', begin)
  input.addEventListener('compositionupdate', update)
  input.addEventListener('input', update)
  input.addEventListener('compositionend', end)
  input.addEventListener('blur', end)
  const render = term.onRender(position)
  const resize = term.onResize(position)
  return () => {
    render.dispose()
    resize.dispose()
    input.removeEventListener('compositionstart', begin)
    input.removeEventListener('compositionupdate', update)
    input.removeEventListener('input', update)
    input.removeEventListener('compositionend', end)
    input.removeEventListener('blur', end)
  }
}

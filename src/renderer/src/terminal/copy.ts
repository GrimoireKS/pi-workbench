import type { Terminal } from '@xterm/xterm'

// xterm maintains its own selection even when the visible terminal uses WebGL.
// Only intercept Ctrl+C when text is selected. Otherwise Pi receives the original key.
export function bindCopy(term: Terminal, host: HTMLElement, copy: () => void) {
  term.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown' || event.isComposing || event.altKey) return true
    const c = event.code === 'KeyC' || event.key.toLowerCase() === 'c'
    const shortcut = (c && (event.ctrlKey || event.metaKey)) || (event.ctrlKey && event.key === 'Insert')
    if (!shortcut || !term.hasSelection()) return true
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) copy()
    return false
  })
  function rightClick(event: MouseEvent) {
    if (!term.hasSelection() || (event.type === 'mousedown' && event.button !== 2)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'contextmenu') copy()
  }
  host.addEventListener('mousedown', rightClick, true)
  host.addEventListener('contextmenu', rightClick, true)
  return () => {
    host.removeEventListener('mousedown', rightClick, true)
    host.removeEventListener('contextmenu', rightClick, true)
  }
}

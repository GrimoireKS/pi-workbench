import { safeMode } from '../layout'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { useWorkbench, type WorkbenchTheme } from '../stores/workbench'
import { bindComposition } from './ime'
import { bindCopy } from './copy'
import { attachPtyOutput } from './output'

interface Props { ptyId: string; isActive: boolean; focusRequest: number }

// Match the stage and scrollbar surfaces in index.css. ANSI colors remain readable in either palette.
const palettes = {
  dark: {
    background: '#0f1117', foreground: '#d8dce5', cursor: '#8ac5bb', cursorAccent: '#0f1117',
    selectionBackground: '#315450b8', selectionInactiveBackground: '#293941b8',
    scrollbarSliderBackground: '#383d49', scrollbarSliderHoverBackground: '#565e6f', scrollbarSliderActiveBackground: '#697387',
    black: '#15171d', red: '#d78996', green: '#8ac6a7', yellow: '#d9b484', blue: '#9ab9e4',
    magenta: '#baa7d8', cyan: '#8ac5bb', white: '#d8dce5',
    brightBlack: '#929aab', brightRed: '#eba1ab', brightGreen: '#a6d5b8', brightYellow: '#ebc89a',
    brightBlue: '#b3cdf2', brightMagenta: '#cdbde5', brightCyan: '#a6dbd0', brightWhite: '#f0f1f5',
  },
  'watercolor-light': {
    background: '#faf9f7', foreground: '#293747', cursor: '#664092', cursorAccent: '#faf9f7',
    selectionBackground: '#d5ddf0', selectionInactiveBackground: '#e3e6f0',
    scrollbarSliderBackground: '#cfc7bd', scrollbarSliderHoverBackground: '#aaa095', scrollbarSliderActiveBackground: '#867c72',
    black: '#293747', red: '#96385e', green: '#216441', yellow: '#964716', blue: '#175998',
    magenta: '#664092', cyan: '#136b69', white: '#344454',
    brightBlack: '#666e7a', brightRed: '#b24169', brightGreen: '#277b50', brightYellow: '#a7521c',
    brightBlue: '#296ab0', brightMagenta: '#8354ae', brightCyan: '#1b7976', brightWhite: '#293747',
  },
} satisfies Record<WorkbenchTheme, ITheme>

function openLink(event: MouseEvent, url: string): void {
  event.preventDefault()
  void window.workbench.openExternal({ url }).catch(() => {
    useWorkbench.getState().setErrorBanner('无法打开此链接。')
  })
}

export const TerminalView = memo(function TerminalView({ ptyId, isActive, focusRequest }: Props) {
  const theme = useWorkbench((s) => s.theme)
  const hostRef = useRef<HTMLDivElement>(null)
  const view = useRef<{ term: Terminal; fit: FitAddon } | null>(null)

  const [selected, setSelected] = useState(false)
  const [copied, setCopied] = useState(false)
  const resetCopy = useRef<number | undefined>(undefined)
  const copy = useCallback(async () => {
    const term = view.current?.term
    const text = term?.getSelection()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      if (view.current?.term !== term) return
      setCopied(true)
      clearTimeout(resetCopy.current)
      resetCopy.current = window.setTimeout(() => setCopied(false), 1000)
    } catch {
      useWorkbench.getState().setErrorBanner('无法写入剪贴板，请重试。')
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current!
    const term = new Terminal({
      cols: 80, rows: 24, scrollback: 2000, cursorBlink: true, macOptionClickForcesSelection: true,
      fontFamily: '"SF Mono", "JetBrains Mono", "Fira Code", Menlo, Monaco, monospace',
      fontSize: 13, lineHeight: 1.35, theme: palettes[useWorkbench.getState().theme],
      linkHandler: { activate: openLink },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon(openLink))
    term.open(host)
    const unbindComposition = bindComposition(term)
    const unbindCopy = bindCopy(term, host, copy)
    const selection = term.onSelectionChange(() => {
      setSelected(term.hasSelection())
      setCopied(false)
    })
    delete host.dataset.restored
    view.current = { term, fit }

    let disposed = false
    let finishWrite: (() => void) | undefined
    let replay = true
    const detach = attachPtyOutput(ptyId, ({ data, snapshot }) => new Promise<void>((done) => {
      finishWrite = done
      if (snapshot) {
        replay = true
        delete host.dataset.restored
        term.reset()
        term.resize(snapshot.cols, snapshot.rows)
      }
      term.write(data, () => {
        if (snapshot && !disposed) {
          replay = false
          host.dataset.restored = 'true'
          host.dispatchEvent(new Event('screen-restored'))
        }
        finishWrite = undefined
        done()
      })
    }))
    const input = term.onData((data) => {
      if (replay) return
      if (useWorkbench.getState().tabs.find((tab) => tab.ptyId === ptyId)?.exitNotice) return
      // Bound each IPC message, including large pastes, without splitting surrogate pairs.
      for (let start = 0; start < data.length;) {
        let end = Math.min(data.length, start + 64 * 1024)
        const code = data.charCodeAt(end - 1)
        if (end < data.length && code >= 0xd800 && code <= 0xdbff) end--
        void window.workbench.pty.write({ ptyId, data: data.slice(start, end) }).catch(() => {
          if (!disposed && useWorkbench.getState().tabs.some((tab) => tab.ptyId === ptyId && tab.cwd)) {
            useWorkbench.getState().setErrorBanner('无法写入终端。')
          }
        })
        start = end
      }
    })
    return () => {
      disposed = true
      detach()
      clearTimeout(resetCopy.current)
      selection.dispose()
      unbindCopy()
      unbindComposition()
      input.dispose()
      finishWrite?.()
      view.current = null
      term.dispose()
    }
  }, [ptyId, copy])

  useEffect(() => {
    if (view.current) view.current.term.options.theme = palettes[theme]
  }, [theme, ptyId])

  useEffect(() => {
    const host = hostRef.current
    const current = view.current
    if (!isActive || !host || !current) return
    const { term, fit } = current
    let frame = 0
    let lastSize: string | undefined
    let addon: WebglAddon | undefined
    let loss: { dispose(): void } | undefined
    let triedWebgl = false
    const releaseWebgl = () => {
      loss?.dispose()
      loss = undefined
      addon?.dispose()
      addon = undefined
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(layout) }
    const layout = () => {
      frame = 0
      if (!host.dataset.restored || host.clientWidth === 0 || host.clientHeight === 0) return
      if (useWorkbench.getState().tabs.find(tab => tab.ptyId === ptyId)?.exitNotice) return
      if (!safeMode && !triedWebgl) {
        triedWebgl = true
        try {
          addon = new WebglAddon()
          loss = addon.onContextLoss(releaseWebgl)
          term.loadAddon(addon)
        } catch { releaseWebgl() }
      }
      fit.fit()
      const { cols, rows } = term
      const size = `${cols}x${rows}`
      if (size !== lastSize && cols <= 1000 && rows <= 1000) {
        lastSize = size
        void window.workbench.pty.resize({ ptyId, cols, rows }).catch(() => { /* PTY may have just exited. */ })
      }
    }
    const observer = new ResizeObserver(schedule)
    host.addEventListener('screen-restored', schedule)
    observer.observe(host)
    schedule()
    return () => {
      host.removeEventListener('screen-restored', schedule)
      observer.disconnect()
      cancelAnimationFrame(frame)
      releaseWebgl()
    }
  }, [isActive, ptyId])

  useEffect(() => {
    const host = hostRef.current
    const current = view.current
    if (!isActive || !host || !current) return
    let frame = 0
    const focus = () => {
      if (host.clientWidth > 0 && host.clientHeight > 0) current.term.focus()
      else frame = requestAnimationFrame(focus)
    }
    frame = requestAnimationFrame(focus)
    return () => cancelAnimationFrame(frame)
  }, [isActive, focusRequest])

  return (
    <div id={`terminal-${ptyId}`} role="tabpanel" aria-labelledby={`tab-${ptyId}`} aria-hidden={!isActive}
      inert={!isActive} className={`terminal-shell absolute inset-0 ${isActive ? '' : 'invisible'}`}>
      <div ref={hostRef} className="terminal-host" />
      {selected && isActive && (
        <button type="button" aria-label="复制终端选区" title="复制选中内容（Ctrl+C / Ctrl+Shift+C / ⌘C）"
          className="absolute top-2 right-5 z-20 rounded-md border border-line bg-card px-2 py-1 text-xs text-ink shadow-sm hover:bg-raised"
          onMouseDown={event => event.preventDefault()} onClick={() => void copy()}>
          {copied ? '已复制' : '复制'}
        </button>
      )}
    </div>
  )
})

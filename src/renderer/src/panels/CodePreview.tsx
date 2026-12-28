import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import HighlightWorker from './highlight.worker?worker'
import type { Token } from './highlight.worker'

let worker: Worker | undefined
let nextId = 0
const pending = new Map<number, (tokens: Token[] | null) => void>()

function stop() {
  worker?.terminate()
  worker = undefined
  for (const finish of pending.values()) finish(null)
  pending.clear()
}

// Use one background worker for the source or all fenced blocks in a document.
// Plain text stays visible even if a grammar is slow, unavailable or fails.
function request(language: string, source: string, apply: (tokens: Token[]) => void) {
  if (!language || ['txt', 'log', 'text'].includes(language) || source.length > 128 * 1024 || pending.size >= 64) return
  if (!worker) {
    try { worker = new HighlightWorker() } catch { return }
    worker.onerror = stop
    worker.onmessage = ({ data }) => pending.get(data.id)?.(data.tokens)
  }
  const id = ++nextId
  const timer = setTimeout(stop, 2500)
  function cleanup() {
    clearTimeout(timer)
    pending.delete(id)
  }
  pending.set(id, tokens => {
    cleanup()
    if (tokens) apply(tokens)
  })
  worker.postMessage({ id, language, source })
  return () => {
    cleanup()
    if (!pending.size) stop()
  }
}

function lines(tokens: Token[]) {
  const rows: ReactNode[][] = [[]]
  for (const [text, classes] of tokens) {
    const parts = text.split(/\r\n?|\n/)
    for (const [index, part] of parts.entries()) {
      if (index) rows.push([])
      const row = rows[rows.length - 1]
      if (part) row.push(classes ? <span className={classes} key={row.length}>{part}</span> : part)
    }
  }
  return rows
}

export const CodePreview = memo(function CodePreview({ content, language, numbered = false }: {
  content: string; language: string; numbered?: boolean
}) {
  const [result, setResult] = useState<{ content: string; language: string; tokens: Token[] } | null>(null)
  const dense = useMemo(() => (content.match(/\r\n?|\n/g)?.length ?? 0) > 10000, [content])
  useEffect(() => {
    if (!dense) return request(language, content, tokens => setResult({ content, language, tokens }))
  }, [content, language, dense])
  const tokens = result?.content === content && result.language === language ? result.tokens : null
  const rows = useMemo(() => numbered && !dense ? lines(tokens ?? [[content, '']]) : null, [content, numbered, dense, tokens])
  if (!numbered) return <code>{tokens?.map(([text, classes], i) =>
    classes ? <span key={i} className={classes}>{text}</span> : text) ?? content}</code>
  return (
    <div tabIndex={0} aria-label="文件源码" className="min-h-0 flex-1 overflow-auto">
      <pre className="source-code font-mono text-xs leading-5">{rows
        ? rows.map((row, index) => <span key={index} className="source-line" data-line={index + 1}><code>{row}{index < rows.length - 1 && '\n'}</code></span>)
        : content}</pre>
    </div>
  )
})

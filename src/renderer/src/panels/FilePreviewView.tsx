import { memo, useEffect, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import type { FsFileResult } from '../../../shared/protocol'
import { useWorkbench, type FileTab } from '../stores/workbench'
import { Icon } from './presentation'

const markdownElements = ['a', 'blockquote', 'br', 'code', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'ol', 'p', 'pre', 'strong', 'ul']

function externalUrl(href: string | undefined): string | undefined {
  if (!href || href.length > 2048 || /[\u0000-\u0020\u007f]/.test(href)) return
  const url = URL.parse(href)
  if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && url.href.length <= 2048) return url.href
}

const markdownComponents: Components = {
  a({ href, children }) {
    const url = externalUrl(href)
    if (!url) return <span title="仅支持打开 HTTP 或 HTTPS 外部链接">{children}</span>
    const open = () => void window.workbench.openExternal({ url }).catch(() => {
      useWorkbench.getState().setErrorBanner('无法打开此链接。')
    })
    return (
      <a href={url} className="text-accent underline underline-offset-2"
        onClick={(event) => { event.preventDefault(); open() }}
        onAuxClick={(event) => { event.preventDefault(); if (event.button === 1) open() }}>
        {children}
      </a>
    )
  },
}

const MarkdownPreview = memo(function MarkdownPreview({ content }: { content: string }) {
  return (
    <div tabIndex={0} aria-label="Markdown 渲染预览" className="min-h-0 flex-1 overflow-auto">
      <article className="mx-auto max-w-4xl space-y-3 px-5 py-4 text-sm leading-relaxed wrap-break-word
        [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-lg
        [&_ol]:list-decimal [&_ul]:list-disc [&_:is(ol,ul)]:pl-6
        [&_blockquote]:border-l-2 [&_blockquote]:border-accent/40 [&_blockquote]:pl-3 [&_blockquote]:text-muted
        [&_hr]:border-line [&_code]:rounded [&_code]:bg-raised [&_code]:px-1 [&_code]:font-mono
        [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-line [&_pre]:bg-card [&_pre]:p-3
        [&_pre]:text-xs [&_pre>code]:bg-transparent [&_pre>code]:p-0">
        <ReactMarkdown skipHtml allowedElements={markdownElements} components={markdownComponents}>{content}</ReactMarkdown>
      </article>
    </div>
  )
})

const TextPreview = memo(function TextPreview({ content }: { content: string }) {
  const gutter = useMemo(() => {
    let count = 1
    for (const _ of content.matchAll(/\r\n?|\n/g)) count++
    return Array.from({ length: count }, (_, index) => index + 1).join('\n')
  }, [content])

  return (
    <div tabIndex={0} aria-label="文件源码" className="min-h-0 flex-1 overflow-auto">
      <div className="grid w-max min-w-full grid-cols-[auto_1fr] font-mono text-xs leading-5">
        <pre aria-hidden="true" className="sticky left-0 select-none border-r border-line bg-surface px-2 py-3 text-right text-muted">{gutter}</pre>
        <pre className="px-3 py-3 whitespace-pre [tab-size:4]">{content}</pre>
      </div>
    </div>
  )
})

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let size = bytes / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++ }
  return `${size.toFixed(1)} ${units[unit]}`
}

export function FilePreviewView({ fileTab }: { fileTab: FileTab }) {
  const { path, name } = fileTab
  const isMarkdown = /\.(md|markdown)$/i.test(name)
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<FsFileResult | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<{ file: FsFileResult; message: string } | null>(null)

  useEffect(() => {
    let current = true
    void window.workbench.explorer.readFile({ path }).then(
      (file) => { if (current) setResult(file) },
      () => { if (current) setResult({ status: 'error', message: '无法读取文件，请刷新重试。' }) },
    )
    return () => { current = false }
  }, [path, revision])

  const file = result?.status === 'ok' ? result : null
  const size = result && 'size' in result ? result.size : null
  async function copyAll(): Promise<void> {
    if (!file || file.truncated) return
    try {
      await navigator.clipboard.writeText(file.content)
      setCopyFeedback({ file, message: '已复制全文。' })
    } catch {
      setCopyFeedback({ file, message: '复制失败，可切换到源码手动复制。' })
    }
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-stage">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-3 py-2 text-xs">
        <div title={path} className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
          <Icon name="file" className="size-3.5 text-muted" />
          <span className="truncate font-medium">{path}</span>
        </div>
        {size !== null && <span title={`${size} 字节`} className="shrink-0 text-muted tabular-nums">{formatSize(size)}</span>}
        {isMarkdown && (
          <div role="group" aria-label="Markdown 查看方式" className="flex shrink-0 items-center gap-0.5 rounded-md border border-line p-0.5">
            <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}
              className="quiet-button h-6 px-1.5 aria-pressed:bg-selected aria-pressed:text-ink">渲染预览</button>
            <button type="button" aria-pressed={mode === 'source'} onClick={() => setMode('source')}
              className="quiet-button h-6 px-1.5 aria-pressed:bg-selected aria-pressed:text-ink">源码</button>
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" className="quiet-button size-7" aria-label="刷新文件" title="刷新文件" disabled={!result}
            onClick={() => { setResult(null); setCopyFeedback(null); setRevision((value) => value + 1) }}>
            <Icon name="refresh" className="size-3.5" />
          </button>
          <button type="button" className="quiet-button h-7 px-1.5" disabled={!file || file.truncated}
            title={file?.truncated ? '预览已截断，无法复制全文' : undefined} onClick={() => void copyAll()}>复制全文</button>
        </div>
        {file?.truncated && <p className="w-full text-warning">预览已截断，仅显示文件开头，无法复制全文。</p>}
        <span role="status" className={copyFeedback && copyFeedback.file === result ? 'w-full text-muted' : 'sr-only'}>
          {copyFeedback && copyFeedback.file === result ? copyFeedback.message : ''}
        </span>
      </header>
      {file ? (
        file.content === '' && !file.truncated ? <p className="px-4 py-5 text-sm text-muted">此文件为空。</p>
          : isMarkdown && mode === 'preview' ? <MarkdownPreview content={file.content} /> : <TextPreview content={file.content} />
      ) : (
        <p role={result?.status === 'error' ? 'alert' : 'status'} className="px-4 py-5 text-sm text-muted">
          {!result ? '正在读取文件…' : result.status === 'binary' ? '这是二进制文件，无法以文本预览。'
            : result.status === 'too_large' ? '文件超过预览大小限制，请使用本地编辑器打开。'
              : result.status === 'error' ? result.message : null}
        </p>
      )}
    </div>
  )
}

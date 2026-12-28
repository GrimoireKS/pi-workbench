import type { FileHandle } from 'node:fs/promises'
import type { HistoryRequest, HistoryPage, HistoryItem } from '../../shared/protocol'
import { readRange, registerReadRoot } from '../fs-boundary'
import type { ResolvedSession } from './messages'
import { lines } from './parser'
import { isSessionPath } from './paths'

const PAGE = 40
interface Entry {
  id: string; parent: string | null; offset: number; length: number; label: string; match: boolean
}
type Index = { entries: Map<string, Entry>; leaves: Set<string>; skipped: number }
let cache: { key: string; index: Promise<Index> } | undefined

function str(value: unknown): string { return typeof value === 'string' ? value : '' }

function decode(line: Buffer, limit: number) {
  const row = JSON.parse(line.toString('utf8'))
  const msg = row.message ?? {}
  const item: HistoryItem = {
    role: str(msg.role) || str(row.type), time: str(row.timestamp).slice(0, 64),
    model: str(msg.model).slice(0, 128), tokens: Number(msg.usage?.totalTokens) || 0, text: '', details: [],
  }
  function detail(title: string, body: string) {
    if (item.details.length >= 80 || limit <= 0) return
    item.details.push({ title: title.slice(0, 128), body: body.slice(0, limit) + (body.length > limit ? '\n…（已截断）' : '') })
    limit -= body.length
  }
  const blocks = Array.isArray(msg.content) ? msg.content : []
  const text = str(msg.content) || blocks.map((b: { text?: unknown }) => str(b?.text)).filter(Boolean).join('\n') || str(row.summary)
  const visible = ['message', 'compaction', 'branch_summary'].includes(row.type)
  if (item.role === 'toolResult') detail(`${msg.isError ? '失败 · ' : ''}${str(msg.toolName) || '工具结果'}`, text)
  else if (item.role === 'bashExecution') detail('$ ' + str(msg.command), str(msg.output))
  else {
    item.text = text.slice(0, limit) + (text.length > limit ? '\n…（已截断）' : '')
    limit -= item.text.length
  }
  for (const b of blocks) {
    if (b?.type === 'thinking') detail('思考', str(b.thinking))
    if (b?.type === 'toolCall') detail('调用 · ' + str(b.name), JSON.stringify(b.arguments ?? {}, null, 2))
    if (b?.type === 'image') detail('图片', str(b.mimeType))
  }
  return { row, visible, item }
}

// Keep only offsets and branch metadata in the worker. Never send raw image data to the UI.
async function scan(file: FileHandle, size: number, query: string, sessionId: string): Promise<Index> {
  const entries = new Map<string, Entry>()
  const leaves = new Set<string>()
  let skipped = 0, offset = 0, previous: string | null = null
  for await (const { line, length } of lines(file, size)) {
    const start = offset
    offset += length + 1
    if (!line) { skipped++; continue }
    if (!line.length) continue
    let data
    try { data = decode(line, query ? 4 * 1024 * 1024 : 96) } catch { skipped++; continue }
    const { row, item, visible } = data
    if (!start) {
      if (row.type !== 'session' || row.id !== sessionId) throw new Error('Session changed')
      continue
    }
    const id = str(row.id).slice(0, 256) || '#' + start
    const parent: string | null = row.parentId === null ? null : str(row.parentId) || previous
    if (entries.size >= 250000) throw new Error('History index limit exceeded')
    if (parent) leaves.delete(parent)
    leaves.add(id)
    previous = id
    const match = visible && (!query || [item.text, ...item.details.flatMap(d => [d.title, d.body])]
      .some(value => value.toLowerCase().includes(query)))
    entries.set(id, { id, parent, offset: start, length, match,
      label: (item.text || item.details[0]?.title || item.time || id).slice(0, 48).replace(/\s+/g, ' ') })
  }
  return { entries, leaves, skipped }
}

export async function history(root: string, session: ResolvedSession | null, request: HistoryRequest): Promise<HistoryPage> {
  if (!session) throw new Error('Unknown session')
  const boundary = await registerReadRoot(root)
  if (!isSessionPath(boundary.root, session.path)) throw new Error('Invalid session path')
  return boundary.withFile(session.path, async (file, stats) => {
    const query = request.query.trim().toLowerCase()
    const key = JSON.stringify([session.path, session.sessionId, String(stats.ino), String(stats.mtimeNs), Number(stats.size), query])
    if (key !== cache?.key) cache = { key, index: scan(file, Number(stats.size), query, session.sessionId) }
    const { entries, leaves, skipped } = await cache.index.catch(error => {
      if (cache?.key === key) cache = undefined
      throw error
    })
    const branches = [...leaves].reverse().slice(0, 1000).map(id => ({ id, label: entries.get(id)!.label }))
    const chain: Entry[] = []
    const seen = new Set<string>()
    let current = entries.get(leaves.has(request.branch) ? request.branch : branches[0]?.id)
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      if (current.match) chain.push(current)
      current = current.parent ? entries.get(current.parent) : undefined
    }
    const pages = Math.max(1, Math.ceil(chain.length / PAGE))
    const page = request.page < 0 ? pages - 1 : Math.min(request.page, pages - 1)
    const items: HistoryItem[] = []
    for (const entry of chain.reverse().slice(page * PAGE, (page + 1) * PAGE)) {
      items.push(decode(await readRange(file, entry.offset, entry.length), 48000).item)
    }
    return { items, page, pages, total: chain.length, skipped, branches }
  })
}

import type { FileHandle } from 'node:fs/promises'
import { isAbsolutePath } from '../fs-boundary'

const MAX_LINE_BYTES = 4 * 1024 * 1024
const CHUNK_BYTES = 128 * 1024
const MAX_MESSAGE_CHARS = 12_000
const MAX_INDEXED_MESSAGES = 500

export interface IndexedMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: number | null
  isActiveBranch: boolean
}

interface ParsedSession {
  session_id: string
  cwd: string
  version: number
  timestamp: string
  parent_session: string | null
  title: string
  summary: string
  message_count: number
  messages: IndexedMessage[]
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function parse(line: Buffer | null): Record<string, unknown> | undefined {
  if (line) {
    try { return record(JSON.parse(line.toString('utf8'))) } catch { /* Malformed record. */ }
  }
  return undefined
}

// A null line exceeded the budget. Discard its remaining bytes without buffering them.
export async function* lines(file: FileHandle, size: number) {
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
  let parts: Buffer[] = []
  let length = 0
  let position = 0
  while (position < size) {
    const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - position), position)
    if (!bytesRead) throw new Error('Session changed while reading')
    position += bytesRead
    let start = 0
    while (start < bytesRead) {
      const newline = chunk.subarray(0, bytesRead).indexOf(10, start)
      const end = newline < 0 ? bytesRead : newline
      const part = chunk.subarray(start, end)
      length += part.length
      if (length > MAX_LINE_BYTES) parts = []
      if (newline < 0) {
        if (length <= MAX_LINE_BYTES) parts.push(Buffer.from(part))
        break
      }
      yield {
        line: length > MAX_LINE_BYTES ? null : parts.length ? Buffer.concat([...parts, part], length) : part,
        terminated: true, length,
      }
      parts = []
      length = 0
      start = end + 1
    }
  }
  if (length) yield { line: length > MAX_LINE_BYTES ? null : Buffer.concat(parts, length), terminated: false, length }
}

function shortText(text: string, limit: number): string {
  let result = ''
  let space = false
  let count = 0
  for (const char of text) {
    if (/\s/u.test(char)) {
      space = result.length > 0
    } else if (!/[\x00-\x1f\x7f-\x9f]/u.test(char)) {
      if (space && count + 1 < limit) { result += ' '; count++ }
      space = false
      result += char
      if (++count === limit) break
    }
  }
  return result
}

function userSummary(content: unknown): string {
  if (typeof content === 'string') return shortText(content, 120)
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  let remaining = 120
  for (const block of content) {
    const part = record(block)
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    const text = shortText(part.text, remaining)
    if (!text) continue
    parts.push(text)
    remaining -= Array.from(text).length + 1
    if (remaining <= 0) break
  }
  return parts.join(' ')
}

function indexedText(content: unknown): string {
  const parts: string[] = []
  let remaining = MAX_MESSAGE_CHARS
  for (const block of typeof content === 'string' ? [{ type: 'text', text: content }]
    : Array.isArray(content) ? content : []) {
    const part = record(block)
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    const raw = part.text.trim()
    if (!raw) continue
    if (parts.length) remaining-- // Newline between text blocks.
    let end = Math.min(remaining, raw.length)
    if (raw.charCodeAt(end) >= 0xdc00 && raw.charCodeAt(end) <= 0xdfff) end--
    if (end <= 0) break
    parts.push(raw.slice(0, end).replaceAll('\0', ' '))
    remaining -= end
    if (end < raw.length || remaining <= 1) break
  }
  return parts.join('\n').trim()
}

function entryId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined
}

function messageTimestamp(entry: unknown, message: unknown): number | null {
  const timestamp = typeof entry === 'string' ? Date.parse(entry) : entry
  if (typeof timestamp === 'number' && Number.isSafeInteger(timestamp)) return timestamp
  return typeof message === 'number' && Number.isSafeInteger(message) ? message : null
}

export async function parseSession(file: FileHandle, size: number): Promise<ParsedSession | null> {
  let header: Omit<ParsedSession, 'title' | 'summary' | 'message_count' | 'messages'> | undefined
  let title = ''
  let summary = ''
  let count = 0
  let sawUser = false
  const parents = new Map<string, string | undefined>()
  let lastMessageId: string | undefined
  const recent: (Omit<IndexedMessage, 'isActiveBranch'> & { id?: string })[] = []
  let next = 0
  for await (const { line, terminated } of lines(file, size)) {
    const entry = parse(line)
    if (!header) {
      // An unfinished first write is not evidence that a previously indexed file is invalid.
      if (!entry && line && !terminated) throw new Error('Incomplete session header')
      if (entry?.type !== 'session' || !isAbsolutePath(entry.cwd) ||
          typeof entry.id !== 'string' || !entry.id || entry.id.length > 256 || entry.id.includes('\0') ||
          typeof entry.timestamp !== 'string' || !entry.timestamp || entry.timestamp.length > 128) return null
      const version = entry.version ?? 1 // Pi treats legacy headers without version as v1.
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return null
      header = {
        session_id: entry.id, cwd: entry.cwd, timestamp: entry.timestamp, version,
        parent_session: typeof entry.parentSession === 'string' && entry.parentSession.length <= 4096
          ? entry.parentSession : null,
      }
    } else if (entry) {
      // Non-message entries (and messages without text) may connect two indexed messages.
      const id = entryId(entry.id)
      if (id !== undefined) parents.set(id, entryId(entry.parentId))
      if (entry.type === 'session_info' && typeof entry.name === 'string') {
        title = shortText(entry.name, 256) || title
      } else if (entry.type === 'message') {
        const message = record(entry.message)
        if (typeof message?.role !== 'string' || !message.role) continue
        if (id !== undefined) lastMessageId = id
        count++
        if (!sawUser && message.role === 'user') {
          sawUser = true
          summary = userSummary(message.content)
        }
        if (message.role !== 'user' && message.role !== 'assistant') continue
        const content = indexedText(message.content)
        if (!content) continue
        // Keep the most recent messages without capping the parent table needed for traversal.
        recent[next] = { id, role: message.role, content, timestamp: messageTimestamp(entry.timestamp, message.timestamp) }
        next = (next + 1) % MAX_INDEXED_MESSAGES
      }
    }
  }
  if (!size) throw new Error('Empty session file may still be written')
  if (!header) return null
  const active = new Set<string>()
  for (let id = lastMessageId; id !== undefined && !active.has(id); id = parents.get(id)) active.add(id)
  const legacyLinear = lastMessageId === undefined // v1 messages have no branch IDs.
  const offset = recent.length < MAX_INDEXED_MESSAGES ? 0 : next
  const messages = [...recent.slice(offset), ...recent.slice(0, offset)].map(({ id, ...message }) => ({
    ...message, isActiveBranch: legacyLinear || (id !== undefined && active.has(id)),
  }))
  return { ...header, title: title || summary || 'Untitled', summary, message_count: count, messages }
}

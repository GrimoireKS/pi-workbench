import { dirname, join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { watch } from 'chokidar'
import type {
  ProjectGroup, SessionListRequest, SessionListResult, SessionSearchHit, SessionSearchRequest, SessionSearchResult,
} from '../../shared/protocol'
import { isMissing, registerReadRoot, resolveWorkingDirectory } from '../fs-boundary'
import {
  InvalidSessionSearchRequest, validateSessionSearch,
  type ResolvedProject, type ResolvedSession, type WorkerRequest, type WorkerResponse,
} from './messages'
import { parseSession, type IndexedMessage } from './parser'
import { isProjectDirectory, isSessionFilename, makeKey } from './paths'
import { openIndex, toSessionMeta, type SessionRow } from './schema'

const PAGE_SIZE = 100
const port = parentPort
if (!port) throw new Error('Session index requires a worker thread')
const { sessionsRoot, databasePath } = workerData as { sessionsRoot: string; databasePath: string }
const db = openIndex(databasePath)
const byKey = db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE session_key = ?')
const byCwd = db.prepare<[], { cwd: string }>('SELECT DISTINCT cwd FROM sessions')
const all = db.prepare<[], SessionRow>('SELECT * FROM sessions')
const write = db.prepare<SessionRow>(`
  INSERT INTO sessions VALUES (@path, @session_key, @session_id, @cwd, @cwd_exists,
    @version, @timestamp, @parent_session, @title, @summary, @message_count, @mtime, @size)
  ON CONFLICT(path) DO UPDATE SET session_key = excluded.session_key, session_id = excluded.session_id,
    cwd = excluded.cwd, cwd_exists = excluded.cwd_exists, version = excluded.version,
    timestamp = excluded.timestamp, parent_session = excluded.parent_session, title = excluded.title,
    summary = excluded.summary, message_count = excluded.message_count, mtime = excluded.mtime, size = excluded.size
`)
const remove = db.prepare<[string]>('DELETE FROM sessions WHERE path = ?')
const clearMessages = db.prepare<[string]>('DELETE FROM session_messages WHERE session_path = ?')
const insertMessage = db.prepare<[string, IndexedMessage['role'], number, number | null, string]>(`
  INSERT INTO session_messages(session_path, role, is_active_branch, timestamp, content) VALUES (?, ?, ?, ?, ?)
`)
const setCwdExists = db.prepare<[number, string]>(
  'UPDATE sessions SET cwd_exists = ?1 WHERE cwd = ?2 AND cwd_exists != ?1',
)
const listPage = db.prepare(`
  SELECT * FROM sessions
  WHERE (@filter = '' OR instr(lower(title), lower(@filter)) > 0 OR instr(lower(path), lower(@filter)) > 0
    OR instr(lower(cwd), lower(@filter)) > 0)
    AND (@mtime IS NULL OR mtime < @mtime OR (mtime = @mtime AND path > @path))
  ORDER BY mtime DESC, path ASC LIMIT ${PAGE_SIZE + 1}
`)

function post(message: WorkerResponse): void { port!.postMessage(message) }

function list({ filter, cursor }: SessionListRequest): SessionListResult {
  filter = filter.trim()
  let mtime: number | null = null
  let path: string | null = null
  if (cursor !== undefined) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
      if (!Array.isArray(parsed) || parsed.length !== 3 || !Number.isFinite(parsed[0]) ||
          typeof parsed[1] !== 'string' || parsed[1].length > 4096 || parsed[2] !== filter) throw new Error()
      ;[mtime, path] = parsed
    } catch { throw new Error('Invalid session list cursor') }
  }
  const rows = listPage.all({ filter, mtime, path }) as SessionRow[]
  const more = rows.length > PAGE_SIZE
  if (more) rows.pop()
  const last = rows.at(-1)
  const groups = new Map<string, ProjectGroup>()
  for (const row of rows) {
    let group = groups.get(row.cwd)
    if (!group) {
      group = { projectKey: makeKey('project', row.cwd), cwd: row.cwd, cwdExists: !!row.cwd_exists, sessions: [] }
      groups.set(row.cwd, group)
    }
    group.sessions.push(toSessionMeta(row))
  }
  return {
    groups: [...groups.values()],
    nextCursor: more && last ? Buffer.from(JSON.stringify([last.mtime, last.path, filter])).toString('base64url') : null,
  }
}

function resolveSession(key: string): ResolvedSession | null {
  const row = byKey.get(key)
  return row ? { path: row.path, cwd: row.cwd, sessionId: row.session_id } : null
}

function resolveProject(key: string): ResolvedProject | null {
  const row = byCwd.all().find(({ cwd }) => makeKey('project', cwd) === key)
  return row ?? null
}

type MatchField = SessionSearchHit['matchField']
interface SearchRow extends SessionRow {
  match_field: MatchField
  match_text: string
  is_active_branch: 0 | 1
  match_timestamp: number | null
  total: number
}

function asciiLower(text: string): string { return text.replace(/[A-Z]/g, (char) => char.toLowerCase()) }

function excerpt(text: string, query: string, trigram: boolean): Pick<SessionSearchHit, 'snippet' | 'highlights'> {
  // SQLite's lower() folds only ASCII; the trigram tokenizer folds Unicode too.
  const haystack = trigram ? text : asciiLower(text)
  const literal = (trigram ? query : asciiLower(query)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(?=(${literal}))`, trigram ? 'giu' : 'gu')
  const first = haystack.matchAll(pattern).next().value
  const matchLength = first?.[1].length ?? 0
  const width = Math.max(120, matchLength)
  let start = Math.max(0, Math.min((first?.index ?? 0) - Math.floor((width - matchLength) / 2), text.length - width))
  let end = Math.min(text.length, start + width)
  const splitsSurrogate = (index: number) => /[\udc00-\udfff]/.test(text.charAt(index))
  if (splitsSurrogate(start)) start--
  if (splitsSurrogate(end)) end++
  const prefix = start > 0 ? '…' : ''
  const highlights: [number, number][] = []
  pattern.lastIndex = start
  for (const match of haystack.matchAll(pattern)) {
    const matchEnd = match.index + match[1].length
    if (matchEnd > end) break
    highlights.push([match.index - start + prefix.length, matchEnd - start + prefix.length])
  }
  return { snippet: prefix + text.slice(start, end) + (end < text.length ? '…' : ''), highlights }
}

// Metadata/title: 5, active user: 4, active assistant: 3, cwd: 2, historical: 1.
function messageScore(alias: string): string {
  return `CASE WHEN ${alias}.is_active_branch = 0 THEN 1 WHEN ${alias}.role = 'user' THEN 4 ELSE 3 END`
}

function search(request: SessionSearchRequest): SessionSearchResult {
  const { query, scope, projectKey, timeRange, limit } = validateSessionSearch(request)
  const project = projectKey === undefined ? undefined : resolveProject(projectKey)
  if (project === null) return { hits: [], total: 0, query }
  const filters: string[] = []
  if (project) filters.push('s.cwd = @cwd')
  if (timeRange !== 'all') filters.push('s.mtime >= @since')
  const now = new Date()
  const since = timeRange === 'all' ? null : timeRange === 'today' ? now.setHours(0, 0, 0, 0)
    : now.getTime() - (timeRange === '7d' ? 7 : 30) * 86_400_000
  const where = (...conditions: string[]) => {
    const clauses = [...filters, ...conditions]
    return clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  }
  const params = { query, limit, since, cwd: project?.cwd ?? null, phrase: `"${query.replaceAll('"', '""')}"` }
  if (!query) {
    const rows = db.prepare<typeof params, SessionRow & { total: number }>(`
      SELECT s.*, count(*) OVER () AS total FROM sessions s ${where()}
      ORDER BY s.mtime DESC, s.path ASC LIMIT @limit
    `).all(params)
    return {
      query, total: rows[0]?.total ?? 0,
      hits: rows.map((row) => ({
        session: toSessionMeta(row), matchField: 'title', snippet: row.summary || row.title,
        highlights: [], isActiveBranch: true, matchTimestamp: null,
      })),
    }
  }

  // FTS5 counts Unicode code points, not JS UTF-16 code units.
  const trigram = [...query].length >= 3
  const candidates: string[] = []
  if (scope !== 'body') {
    const titleMatch = 'instr(lower(s.title), lower(@query)) > 0'
    candidates.push(`
      SELECT s.path, NULL AS message_id, CASE WHEN ${titleMatch} THEN 5 ELSE 2 END AS score
      FROM sessions s ${where(`(${titleMatch} OR instr(lower(s.cwd), lower(@query)) > 0)`)}
    `)
  }
  if (scope !== 'title') {
    candidates.push(trigram ? `
      SELECT s.path, m.id AS message_id, ${messageScore('m')} AS score
      FROM session_messages_fts
      JOIN session_messages m ON m.id = session_messages_fts.rowid
      JOIN sessions s ON s.path = m.session_path
      ${where('session_messages_fts MATCH @phrase')}
    ` : `
      SELECT s.path, m.id AS message_id, ${messageScore('m')} AS score
      FROM sessions s JOIN session_messages m ON m.id = (
        SELECT sm.id FROM session_messages sm
        WHERE sm.session_path = s.path AND instr(lower(sm.content), lower(@query)) > 0
        ORDER BY ${messageScore('sm')} DESC, sm.id DESC LIMIT 1
      ) ${where()}
    `) // The short query scans at most the retained messages per session and emits one candidate per session.
  }
  const rows = db.prepare<typeof params, SearchRow>(`
    WITH candidates AS (${candidates.join(' UNION ALL ')}),
    ranked AS (
      SELECT *, row_number() OVER (PARTITION BY path ORDER BY score DESC, message_id DESC) AS position
      FROM candidates
    )
    SELECT s.*, count(*) OVER () AS total,
      CASE WHEN r.score = 5 THEN 'title' WHEN r.score = 2 THEN 'cwd' ELSE m.role END AS match_field,
      CASE WHEN r.score = 5 THEN s.title WHEN r.score = 2 THEN s.cwd ELSE m.content END AS match_text,
      coalesce(m.is_active_branch, 1) AS is_active_branch, m.timestamp AS match_timestamp
    FROM ranked r JOIN sessions s ON s.path = r.path LEFT JOIN session_messages m ON m.id = r.message_id
    WHERE r.position = 1
    ORDER BY r.score DESC, s.mtime DESC, s.path ASC LIMIT @limit
  `).all(params)
  return {
    query, total: rows[0]?.total ?? 0,
    hits: rows.map((row) => ({
      session: toSessionMeta(row), matchField: row.match_field,
      ...excerpt(row.match_text, query, trigram && (row.match_field === 'user' || row.match_field === 'assistant')),
      isActiveBranch: !!row.is_active_branch, matchTimestamp: row.match_timestamp,
    })),
  }
}

type SessionUpsert = { row: SessionRow; messages: IndexedMessage[] }

const commit = db.transaction((upserts: SessionUpsert[], deletes: Iterable<string>, availability: Map<string, 0 | 1>) => {
  let changed = false
  for (const { row, messages } of upserts) {
    write.run(row)
    clearMessages.run(row.path)
    for (const message of messages) {
      insertMessage.run(row.path, message.role, Number(message.isActiveBranch), message.timestamp, message.content)
    }
    changed = true
  }
  for (const path of deletes) if (remove.run(path).changes) changed = true
  for (const [cwd, exists] of availability) if (setCwdExists.run(exists, cwd).changes) changed = true
  return changed
})

let stopping = false
let scanning: Promise<void> | undefined
let again = false
let debounce: NodeJS.Timeout | undefined

function update(upserts: SessionUpsert[], deletes: Iterable<string>, availability = new Map<string, 0 | 1>()): void {
  if (!stopping && commit(upserts, deletes, availability)) post({ type: 'changed' })
}

async function scan(): Promise<void> {
  const cache = new Map<string, Map<string, SessionRow>>()
  for (const row of all.all()) {
    const directory = dirname(row.path)
    const files = cache.get(directory) ?? new Map<string, SessionRow>()
    files.set(row.path, row)
    cache.set(directory, files)
  }
  // Check work directories independently of JSONL changes, even for temporarily unreadable files.
  const availability = new Map<string, 0 | 1>()
  async function checkCwd(cwd: string): Promise<0 | 1> {
    const existing = availability.get(cwd)
    if (existing !== undefined) return existing
    const exists = await resolveWorkingDirectory(cwd).then(() => 1 as const, () => 0 as const)
    availability.set(cwd, exists)
    return exists
  }
  for (const { cwd } of byCwd.all()) {
    if (stopping) return
    await checkCwd(cwd)
  }
  update([], [], availability)

  let boundary: Awaited<ReturnType<typeof registerReadRoot>>
  let directories
  try {
    boundary = await registerReadRoot(sessionsRoot)
    directories = await boundary.readDirectory('.')
  } catch (error) {
    if (isMissing(error)) update([], [...cache.values()].flatMap((files) => [...files.keys()]))
    return
  }
  for (const directory of directories) {
    if (stopping) return
    if (!directory.isDirectory() || !isProjectDirectory(directory.name)) continue
    const directoryPath = join(boundary.root, directory.name)
    const oldFiles = cache.get(directoryPath) ?? new Map<string, SessionRow>()
    cache.delete(directoryPath)
    let files
    try { files = await boundary.readDirectory(directory.name) } catch { continue }
    const upserts: SessionUpsert[] = []
    let bufferedMessages = 0
    for (const file of files) {
      if (stopping) return
      if (!file.isFile() || !isSessionFilename(file.name)) continue
      const path = join(directoryPath, file.name)
      const old = oldFiles.get(path)
      oldFiles.delete(path)
      try {
        const before = await boundary.statPath(path)
        if (!before.isFile()) continue
        const mtime = Number(before.mtimeNs) / 1e6
        if (old?.mtime === mtime && BigInt(old.size) === before.size) continue
        const upsert = await boundary.withFile(path, async (handle, stats): Promise<SessionUpsert | null> => {
          const size = Number(stats.size)
          if (!Number.isSafeInteger(size)) return null
          const parsed = await parseSession(handle, size)
          if (!parsed) return null
          const { messages, ...metadata } = parsed
          return { messages, row: {
            ...metadata, path, session_key: makeKey('session', path),
            cwd_exists: await checkCwd(metadata.cwd), size, mtime: Number(stats.mtimeNs) / 1e6,
          } }
        })
        if (upsert) {
          upserts.push(upsert)
          bufferedMessages += upsert.messages.length
        } else if (old) oldFiles.set(path, old) // An invalid, complete header is not indexable.
      } catch { /* A changing/unreadable file leaves its last valid row intact. */ }
      if (upserts.length === 64 || bufferedMessages >= 500) {
        update(upserts, [])
        upserts.length = bufferedMessages = 0
      }
    }
    update(upserts, oldFiles.keys())
  }
  update([], [...cache.values()].flatMap((files) => [...files.keys()]))
}

function reconcile(): void {
  if (stopping) return
  if (scanning) { again = true; return }
  scanning = scan().catch(() => console.warn('Session index reconciliation failed.')).finally(() => {
    scanning = undefined
    if (again) { again = false; schedule() }
  })
}

function schedule(): void {
  if (stopping || debounce) return
  debounce = setTimeout(() => { debounce = undefined; reconcile() }, 200)
}

// Watch directories; chokidar v4 takes literal paths. Only the expected layout is relevant.
const watcher = watch(sessionsRoot, {
  ignoreInitial: true, followSymlinks: false, depth: 1,
})
watcher.on('all', (_event, path) => {
  if (path === sessionsRoot || isProjectDirectory(path.slice(path.lastIndexOf('/') + 1)) ||
      (isProjectDirectory(dirname(path).slice(dirname(path).lastIndexOf('/') + 1)) && isSessionFilename(path))) schedule()
}).on('ready', schedule).on('error', () => { /* Periodic reconciliation remains available. */ })
const timer = setInterval(reconcile, 30_000)

port.on('message', (message: WorkerRequest) => {
  const { requestId } = message
  if (stopping) return
  if (message.type === 'shutdown') {
    stopping = true
    clearInterval(timer)
    clearTimeout(debounce)
    void Promise.allSettled([watcher.close(), scanning]).then(() => {
      db.close()
      post({ type: 'result', requestId, value: null })
      port.close()
    })
    return
  }
  try {
    const value = message.type === 'list' ? list(message.request)
      : message.type === 'search' ? search(message.request)
      : message.type === 'resolveSession' ? resolveSession(message.key) : resolveProject(message.key)
    post({ type: 'result', requestId, value })
  } catch (error) {
    const knownError = error instanceof InvalidSessionSearchRequest ||
      (error instanceof Error && error.message === 'Invalid session list cursor')
    post({ type: 'error', requestId, message: knownError ? error.message : 'Session index request failed' })
  }
})
reconcile()

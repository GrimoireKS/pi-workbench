import type { SessionListRequest, SessionListResult } from '../../shared/protocol'
import { shortPath } from '../../shared/sorting'
import { makeKey } from './paths'
import { toSessionMeta, type SessionRow, type openIndex } from './schema'

const PAGE_SIZE = 100
type Rank = number | string
type ListRow = SessionRow & { session_rank: Rank }

export function createSessionList(db: ReturnType<typeof openIndex>) {
  db.function('project_name', { deterministic: true }, (cwd: string) => shortPath(cwd).toLowerCase())
  // Group before paging so a large history cannot hide the other folders.
  const folders = db.prepare(`
    SELECT cwd, max(cwd_exists) AS present, count(*) AS total, max(mtime) AS updated
    FROM sessions GROUP BY cwd
    ORDER BY CASE @project WHEN 'name' THEN project_name(cwd) WHEN 'count' THEN -count(*) ELSE -max(mtime) END, cwd
  `)
  const page = db.prepare(`
    WITH ranked AS (
      SELECT *, CASE @session WHEN 'title' THEN lower(title) WHEN 'messages' THEN -message_count
        WHEN 'created' THEN coalesce(-julianday(timestamp), 1e10)
        WHEN 'oldest' THEN coalesce(julianday(timestamp), 1e10)
        ELSE -mtime END AS session_rank
      FROM sessions
      WHERE cwd = @cwd AND (@filter = '' OR instr(lower(title), lower(@filter)) > 0
        OR instr(lower(path), lower(@filter)) > 0)
    )
    SELECT * FROM ranked WHERE @rank IS NULL OR (session_rank, path) > (@rank, @path)
    ORDER BY session_rank, path LIMIT ${PAGE_SIZE + 1}
  `)

  return function list({ filter, cursor, order, projectKey }: SessionListRequest): SessionListResult {
    const { project = 'updated', session = 'updated' } = order ?? {}
    const projects = cursor ? undefined : (folders.all({ project }) as {
      cwd: string; present: number; total: number; updated: number
    }[]).map(row => ({
      projectKey: makeKey('project', row.cwd), cwd: row.cwd, cwdExists: !!row.present,
      total: row.total, latestMtime: row.updated,
    }))
    if (!projectKey) return { projects, sessions: [], nextCursor: null }
    filter = filter.trim()
    let rank: Rank | null = null
    let path: string | null = null
    let cwd = projects?.find(p => p.projectKey === projectKey)?.cwd
    if (cursor !== undefined) {
      try {
        const data: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
        if (!Array.isArray(data) || data.length !== 5 || data[0] !== filter || data[1] !== session ||
            !validRank(data[2], true) || makeKey('project', data[2]) !== projectKey ||
            !validRank(data[3], session === 'title') || !validRank(data[4], true)) throw new Error()
        ;[, , cwd, rank, path] = data
      } catch { throw new Error('Invalid session list cursor') }
    }
    if (cwd === undefined) return { projects, sessions: [], nextCursor: null }
    const rows = page.all({ cwd, filter, session, rank, path }) as ListRow[]
    const more = rows.length > PAGE_SIZE
    if (more) rows.pop()
    const last = rows.at(-1)
    return {
      projects, sessions: rows.map(toSessionMeta),
      nextCursor: more && last ? Buffer.from(JSON.stringify([
        filter, session, last.cwd, last.session_rank, last.path,
      ])).toString('base64url') : null,
    }
  }
}

function validRank(value: unknown, string: boolean): boolean {
  return string ? typeof value === 'string' && value.length <= 4096 : Number.isFinite(value)
}

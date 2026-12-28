import type { ProjectGroup, SessionListRequest, SessionListResult } from '../../shared/protocol'
import { shortPath } from '../../shared/sorting'
import { makeKey } from './paths'
import { toSessionMeta, type SessionRow, type openIndex } from './schema'

const PAGE_SIZE = 100
type Rank = number | string
type ListRow = SessionRow & { project_rank: Rank; session_rank: Rank; total: number; updated: number }

// Rank the filtered index before paging. The two tie-breakers also distinguish
// projects with identical directory names and sessions with identical titles.
export function createSessionList(db: ReturnType<typeof openIndex>) {
  db.function('project_name', { deterministic: true }, (cwd: string) => shortPath(cwd).toLowerCase())
  const page = db.prepare(`
    WITH matches AS (
      SELECT rowid AS id, cwd, path, title, mtime, timestamp, message_count, count(*) OVER (PARTITION BY cwd) AS total,
        max(mtime) OVER (PARTITION BY cwd) AS updated
      FROM sessions
      WHERE @filter = '' OR instr(lower(title), lower(@filter)) > 0
        OR instr(lower(path), lower(@filter)) > 0 OR instr(lower(cwd), lower(@filter)) > 0
    ), ranked AS (
      SELECT *,
        CASE @project WHEN 'name' THEN project_name(cwd) WHEN 'count' THEN -total ELSE -updated END AS project_rank,
        CASE @session WHEN 'title' THEN lower(title) WHEN 'messages' THEN -message_count
          WHEN 'created' THEN coalesce(-julianday(timestamp), 1e10)
          WHEN 'oldest' THEN coalesce(julianday(timestamp), 1e10)
          ELSE -mtime END AS session_rank
      FROM matches
    ), selected AS (
      SELECT * FROM ranked
      WHERE @afterProject IS NULL OR (project_rank, cwd, session_rank, path) > (@afterProject, @cwd, @afterSession, @path)
      ORDER BY project_rank, cwd, session_rank, path LIMIT ${PAGE_SIZE + 1}
    )
    SELECT s.*, r.total, r.project_rank, r.session_rank,
      CASE WHEN @filter = '' THEN r.updated ELSE
        (SELECT max(mtime) FROM sessions WHERE cwd = r.cwd) END AS updated
    FROM selected r JOIN sessions s ON s.rowid = r.id
    ORDER BY r.project_rank, r.cwd, r.session_rank, r.path
  `)

  return function list({ filter, cursor, order }: SessionListRequest): SessionListResult {
    const { project = 'updated', session = 'updated' } = order ?? {}
    filter = filter.trim()
    let afterProject: Rank | null = null, afterSession: Rank | null = null
    let cwd: string | null = null, path: string | null = null
    if (cursor !== undefined) {
      try {
        const data: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
        if (!Array.isArray(data) || data.length !== 7 || data[0] !== filter || data[1] !== project ||
            data[2] !== session || !validRank(data[3], project === 'name') || !validRank(data[4], true) ||
            !validRank(data[5], session === 'title') || !validRank(data[6], true)) throw new Error()
        ;[, , , afterProject, cwd, afterSession, path] = data
      } catch { throw new Error('Invalid session list cursor') }
    }
    const rows = page.all({ filter, project, session, afterProject, cwd, afterSession, path }) as ListRow[]
    const more = rows.length > PAGE_SIZE
    if (more) rows.pop()
    const last = rows.at(-1)
    const groups = new Map<string, ProjectGroup>()
    for (const row of rows) {
      let group = groups.get(row.cwd)
      if (!group) {
        group = { projectKey: makeKey('project', row.cwd), cwd: row.cwd, cwdExists: !!row.cwd_exists,
          total: row.total, latestMtime: row.updated, sessions: [] }
        groups.set(row.cwd, group)
      }
      group.sessions.push(toSessionMeta(row))
    }
    return {
      groups: [...groups.values()],
      nextCursor: more && last ? Buffer.from(JSON.stringify([
        filter, project, session, last.project_rank, last.cwd, last.session_rank, last.path,
      ])).toString('base64url') : null,
    }
  }
}

function validRank(value: unknown, string: boolean): boolean {
  return string ? typeof value === 'string' && value.length <= 4096 : Number.isFinite(value)
}

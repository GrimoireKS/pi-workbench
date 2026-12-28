import type { HistoryRequest, SessionListRequest, SessionSearchRequest } from '../../shared/protocol'

export class InvalidSessionSearchRequest extends Error {}

export function validateSessionSearch(value: unknown): SessionSearchRequest & { limit: number } {
  const invalid = (): never => { throw new InvalidSessionSearchRequest('Invalid session search request') }
  const required = ['query', 'scope', 'timeRange']
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      !required.every((key) => Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key) && key !== 'projectKey' && key !== 'limit')) {
    return invalid()
  }
  const { query: rawQuery, scope, timeRange, projectKey, limit = 40 } = value as Record<string, unknown>
  if (typeof rawQuery !== 'string' ||
      (scope !== 'all' && scope !== 'title' && scope !== 'body') ||
      (timeRange !== 'all' && timeRange !== 'today' && timeRange !== '7d' && timeRange !== '30d') ||
      (projectKey !== undefined && (typeof projectKey !== 'string' || !/^project:[0-9a-f]{64}$/.test(projectKey))) ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) return invalid()
  const query = rawQuery.trim()
  if (query.length > 200 || query.includes('\0')) return invalid()
  return { query, scope, timeRange, projectKey, limit: Math.min(limit, 100) }
}

export interface ResolvedSession { path: string; sessionId: string; cwd: string }
export interface ResolvedProject { cwd: string }

export type WorkerRequest = { requestId: number } & (
  | { type: 'list'; request: SessionListRequest }
  | { type: 'history'; request: HistoryRequest }
  | { type: 'search'; request: SessionSearchRequest }
  | { type: 'resolveSession'; key: string }
  | { type: 'resolveProject'; key: string }
  | { type: 'shutdown' }
)
export type WorkerResponse =
  | { type: 'changed' }
  | { type: 'result'; requestId: number; value: unknown }
  | { type: 'error'; requestId: number; message: string }

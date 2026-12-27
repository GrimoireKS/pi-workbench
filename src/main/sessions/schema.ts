import Database from 'better-sqlite3'
import type { SessionMeta } from '../../shared/protocol'

export interface SessionRow {
  path: string
  session_key: string
  session_id: string
  cwd: string
  cwd_exists: 0 | 1
  version: number
  timestamp: string
  parent_session: string | null
  title: string
  summary: string
  message_count: number
  mtime: number
  size: number
}

export function openIndex(databasePath: string) {
  const database = new Database(databasePath)
  try {
    database.pragma('journal_mode = WAL')
    database.pragma('foreign_keys = ON')
    database.transaction(() => {
      const version = database.pragma('user_version', { simple: true })
      if (version === 2) return
      if (version !== 0 && version !== 1) throw new Error('Unsupported session index schema')
      if (version === 0) database.exec(`
        CREATE TABLE sessions (
          path TEXT PRIMARY KEY NOT NULL,
          session_key TEXT UNIQUE NOT NULL,
          session_id TEXT NOT NULL,
          cwd TEXT NOT NULL,
          cwd_exists INTEGER NOT NULL CHECK (cwd_exists IN (0, 1)),
          version INTEGER NOT NULL,
          timestamp TEXT NOT NULL,
          parent_session TEXT,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          message_count INTEGER NOT NULL,
          mtime REAL NOT NULL,
          size INTEGER NOT NULL
        );
        CREATE INDEX sessions_by_cwd ON sessions (cwd, mtime DESC, path);
        CREATE INDEX sessions_by_mtime ON sessions (mtime DESC, path);
        CREATE INDEX sessions_by_id ON sessions (session_id);
      `)
      database.exec(`
        CREATE TABLE session_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_path TEXT NOT NULL REFERENCES sessions(path) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          is_active_branch INTEGER NOT NULL CHECK (is_active_branch IN (0, 1)),
          timestamp INTEGER,
          content TEXT NOT NULL
        );
        CREATE INDEX session_messages_by_path ON session_messages (session_path);
        CREATE VIRTUAL TABLE session_messages_fts USING fts5(
          content, content='session_messages', content_rowid='id', tokenize='trigram'
        );
        CREATE TRIGGER session_messages_insert AFTER INSERT ON session_messages BEGIN
          INSERT INTO session_messages_fts(rowid, content) VALUES (new.id, new.content);
        END;
        CREATE TRIGGER session_messages_delete AFTER DELETE ON session_messages BEGIN
          INSERT INTO session_messages_fts(session_messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
        END;
        CREATE TRIGGER session_messages_update AFTER UPDATE ON session_messages BEGIN
          INSERT INTO session_messages_fts(session_messages_fts, rowid, content) VALUES ('delete', old.id, old.content);
          INSERT INTO session_messages_fts(rowid, content) VALUES (new.id, new.content);
        END;
        PRAGMA user_version = 2;
      `)
      // An impossible file size forces the worker to backfill v1 rows without dropping their metadata.
      if (version === 1) database.exec('UPDATE sessions SET size = -1')
    })()
    return database
  } catch (error) {
    database.close()
    throw error
  }
}

export function toSessionMeta(row: SessionRow): SessionMeta {
  return {
    sessionKey: row.session_key, sessionId: row.session_id, cwd: row.cwd, cwdExists: !!row.cwd_exists,
    version: row.version, timestamp: row.timestamp, title: row.title, summary: row.summary,
    messageCount: row.message_count, mtime: row.mtime, size: row.size,
  }
}

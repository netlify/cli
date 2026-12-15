import { lstat, readFile, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { dataHome, exists, writeFileSafely } from './files.js'
import { type DetectSession, SessionExistsError } from './types.js'

const openSqlite = async (file: string) => {
  const { DatabaseSync } = await import('node:sqlite')
  return new DatabaseSync(file)
}

// OpenCode rejects a session whose directory is missing; the run's permission rules are for unattended use.
const DIRECTORY_COLUMNS = [
  ['session', 'directory'],
  ['project', 'worktree'],
  ['project_directory', 'directory'],
]

const adoptSession = async (database: string, sessionId: string, cwd: string) => {
  const db = await openSqlite(database)
  try {
    const row = db.prepare('SELECT directory FROM session WHERE id = ?').get(sessionId) as
      | { directory?: string }
      | undefined
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        ({ name }) => name,
      ),
    )
    if (row?.directory) {
      for (const [table, column] of DIRECTORY_COLUMNS) {
        if (tables.has(table)) {
          db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(cwd, row.directory)
        }
      }
    }
    db.prepare('UPDATE session SET permission = NULL WHERE directory = ?').run(cwd)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
}

export const detectOpencode: DetectSession = async (root) => {
  const database = join(root, 'opencode.db')
  if (!(await exists(database))) return undefined
  const db = await openSqlite(database)
  let id: string | undefined
  try {
    const row = db
      .prepare('SELECT id FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT 1')
      .get() as { id?: string } | undefined
    id = row?.id
  } finally {
    db.close()
  }
  if (!id) return undefined
  const sessionId = id
  return {
    agent: 'opencode',
    id: sessionId,
    writeTranscript: async (out) => {
      const reader = await openSqlite(database)
      try {
        const messages = reader
          .prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id')
          .all(sessionId) as { id: string; data: string }[]
        const parts = reader
          .prepare('SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id')
          .all(sessionId) as { message_id: string; data: string }[]
        const partsByMessage = new Map<string, unknown[]>()
        for (const part of parts) {
          const list = partsByMessage.get(part.message_id) ?? []
          list.push(JSON.parse(part.data) as unknown)
          partsByMessage.set(part.message_id, list)
        }
        for (const message of messages) {
          const line = {
            id: message.id,
            ...(JSON.parse(message.data) as Record<string, unknown>),
            parts: partsByMessage.get(message.id) ?? [],
          }
          out.write(`${JSON.stringify(line)}\n`)
        }
      } finally {
        reader.close()
      }
    },
    // A whole database, so it gets its own file rather than replacing the local one.
    install: async ({ cwd, runId, force, home = homedir(), env = process.env }) => {
      const target = join(dataHome(home, env), 'opencode', 'netlify-agent-runs', `${runId}.db`)
      const journal = `${target}-wal`
      if (!force && (await exists(journal)) && (await lstat(journal)).size > 0) throw new SessionExistsError(target)
      await adoptSession(database, sessionId, await realpath(cwd))
      await writeFileSafely(target, await readFile(database), force)
      await rm(journal, { force: true })
      await rm(`${target}-shm`, { force: true })
      return { paths: [target], command: ['opencode', '--session', sessionId], env: { OPENCODE_DB: target } }
    },
  }
}

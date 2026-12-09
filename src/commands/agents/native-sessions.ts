import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import type { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export type NativeAgent = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'muse'

export interface InstallContext {
  cwd: string
  runId: string
  force?: boolean
  home?: string
  env?: NodeJS.ProcessEnv
}

export interface InstalledSession {
  paths: string[]
  command: string[]
  env: Record<string, string>
}

export interface NativeSession {
  agent: NativeAgent
  id: string
  install: (context: InstallContext) => Promise<InstalledSession>
  writeTranscript: (out: Writable) => Promise<void>
}

export class SessionExistsError extends Error {
  constructor(path: string) {
    super(`${path} already exists and differs from the run's copy. Pass --force to replace it.`)
    this.name = 'SessionExistsError'
  }
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  )

const listFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return listFiles(path)
      return entry.isFile() ? [path] : []
    }),
  )
  return nested.flat()
}

const parseLines = (text: string) =>
  text.split('\n').flatMap((line) => {
    if (!line.trim()) return []
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })

const latestTimestamp = async (file: string) =>
  parseLines(await readFile(file, 'utf8')).reduce(
    (latest, entry) => Math.max(latest, typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) || 0 : 0),
    0,
  )

const newest = async (files: string[]) => {
  const stamps = await Promise.all(files.map(latestTimestamp))
  return files[stamps.indexOf(Math.max(...stamps))]
}

const writeFileSafely = async (target: string, content: Buffer | string, force?: boolean) => {
  if (!force && (await exists(target))) {
    if ((await readFile(target)).equals(Buffer.from(content))) return
    throw new SessionExistsError(target)
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, { flag: force ? 'w' : 'wx' })
}

export const copyTree = async (source: string, target: string, force?: boolean, skip?: (file: string) => boolean) => {
  const files = (await listFiles(source)).filter((file) => !skip?.(relative(source, file)))
  for (const file of files) {
    await writeFileSafely(join(target, relative(source, file)), await readFile(file), force)
  }
  return files.length > 0
}

// Claude Code keys each project's sessions by its working directory with every other character turned into `-`.
export const claudeProjectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')

const claude = async (root: string): Promise<NativeSession | undefined> => {
  const projects = join(root, 'projects')
  const transcripts = (await listFiles(projects)).filter((file) =>
    /^[^/\\]+[/\\][\da-f-]{36}\.jsonl$/.test(relative(projects, file)),
  )
  if (transcripts.length === 0) return undefined
  const transcript = await newest(transcripts)
  const id = basename(transcript, '.jsonl')
  return {
    agent: 'claude',
    id,
    writeTranscript: (out) => pipeline(createReadStream(transcript), out, { end: false }),
    install: async ({ cwd, force, home = homedir(), env = process.env }) => {
      const configDir = env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')
      const target = join(configDir, 'projects', claudeProjectDirName(await realpath(cwd)))
      const paths = [join(target, `${id}.jsonl`)]
      await writeFileSafely(paths[0], await readFile(transcript), force)
      if (await copyTree(join(dirname(transcript), id), join(target, id), force)) paths.push(join(target, id))
      return { paths, command: ['claude', '--resume', id], env: {} }
    },
  }
}

const LOCAL_CODEX_PROVIDER = 'openai'

// The runner talks to the model through its own provider, which a local Codex does not have configured.
const useLocalCodexProvider = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(useLocalCodexProvider)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === 'model_provider' || key === 'model_provider_id' ? LOCAL_CODEX_PROVIDER : useLocalCodexProvider(entry),
    ]),
  )
}

const codex = async (root: string): Promise<NativeSession | undefined> => {
  const rollouts = (await listFiles(join(root, 'sessions'))).filter((file) =>
    /^rollout-.+\.jsonl$/.test(basename(file)),
  )
  if (rollouts.length === 0) return undefined
  const rollout = await newest(rollouts)
  const lines = parseLines(await readFile(rollout, 'utf8'))
  const meta = lines.find((line) => line.type === 'session_meta')?.payload as { id?: string } | undefined
  if (!meta?.id) return undefined
  const { id } = meta
  return {
    agent: 'codex',
    id,
    writeTranscript: (out) => pipeline(createReadStream(rollout), out, { end: false }),
    install: async ({ force, home = homedir(), env = process.env }) => {
      const codexHome = env.CODEX_HOME ?? join(home, '.codex')
      const target = join(codexHome, relative(root, rollout))
      const content = lines.map((line) => JSON.stringify(useLocalCodexProvider(line))).join('\n')
      await writeFileSafely(target, `${content}\n`, force)
      return { paths: [target], command: ['codex', 'resume', id], env: {} }
    },
  }
}

const antigravity = async (root: string): Promise<NativeSession | undefined> => {
  const conversations = (await listFiles(join(root, 'conversations'))).filter((file) => file.endsWith('.db'))
  if (conversations.length === 0) return undefined
  const sizes = await Promise.all(conversations.map(async (file) => (await readFile(file)).length))
  const conversation = conversations[sizes.indexOf(Math.max(...sizes))]
  const id = basename(conversation, '.db')
  const brain = join(root, 'brain', id)
  const transcript = join(brain, '.system_generated', 'logs', 'transcript_full.jsonl')
  return {
    agent: 'antigravity',
    id,
    writeTranscript: async (out) => {
      if (!(await exists(transcript))) throw new Error('This run has no Antigravity transcript to print.')
      await pipeline(createReadStream(transcript), out, { end: false })
    },
    install: async ({ force, home = homedir() }) => {
      const target = join(home, '.gemini', 'antigravity-cli')
      const paths = [join(target, 'conversations', `${id}.db`)]
      await writeFileSafely(paths[0], await readFile(conversation), force)
      if (await copyTree(brain, join(target, 'brain', id), force)) paths.push(join(target, 'brain', id))
      return { paths, command: ['agy', '--conversation', id], env: {} }
    },
  }
}

const openSqlite = async (file: string) => {
  const { DatabaseSync } = await import('node:sqlite')
  return new DatabaseSync(file)
}

// OpenCode refuses a session whose directory does not exist, and the run's permission rules are for unattended runs.
const OPENCODE_DIRECTORY_COLUMNS = [
  ['session', 'directory'],
  ['project', 'worktree'],
  ['project_directory', 'directory'],
]

const adoptOpencodeSession = async (database: string, sessionId: string, cwd: string) => {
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
      for (const [table, column] of OPENCODE_DIRECTORY_COLUMNS) {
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

const opencode = async (root: string): Promise<NativeSession | undefined> => {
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
        for (const message of messages) {
          const line = {
            id: message.id,
            ...(JSON.parse(message.data) as Record<string, unknown>),
            parts: parts
              .filter((part) => part.message_id === message.id)
              .map((part) => JSON.parse(part.data) as unknown),
          }
          out.write(`${JSON.stringify(line)}\n`)
        }
      } finally {
        reader.close()
      }
    },
    // A whole database, so it gets its own file instead of replacing the local one.
    install: async ({ cwd, runId, force, home = homedir(), env = process.env }) => {
      const target = join(dataHome(home, env), 'opencode', 'netlify-agent-runs', `${runId}.db`)
      const journal = `${target}-wal`
      if (!force && (await exists(journal)) && (await lstat(journal)).size > 0) throw new SessionExistsError(target)
      await adoptOpencodeSession(database, sessionId, await realpath(cwd))
      await writeFileSafely(target, await readFile(database), force)
      await rm(journal, { force: true })
      await rm(`${target}-shm`, { force: true })
      return { paths: [target], command: ['opencode', '--session', sessionId], env: { OPENCODE_DB: target } }
    },
  }
}

const dataHome = (home: string, env: NodeJS.ProcessEnv) => env.XDG_DATA_HOME ?? join(home, '.local', 'share')

const transcriptPrinter = (transcript: string, agent: string) => async (out: Writable) => {
  if (!(await exists(transcript))) throw new Error(`This run has no ${agent} transcript to print.`)
  await pipeline(createReadStream(transcript), out, { end: false })
}

const MUSE_RUNTIME_FILES = /(^|[/\\])(\.session\.lock|\.spool)([/\\]|$)/

// Session ids are UUIDv7, so the last in sort order is the most recent.
const muse = async (root: string): Promise<NativeSession | undefined> => {
  const sessions = join(root, 'sessions')
  const transcripts = (await listFiles(sessions))
    .map((file) => relative(sessions, file))
    .filter((file) => /^\d{4}[/\\]\d{2}[/\\]\d{2}[/\\][^/\\]+[/\\]session\.jsonl$/.test(file))
    .sort((a, b) => basename(dirname(a)).localeCompare(basename(dirname(b))))
  const latest = transcripts.at(-1)
  if (!latest) return undefined
  const sessionDir = dirname(latest)
  const id = basename(sessionDir)
  const view = join('.msp-view-v1', id)
  return {
    agent: 'muse',
    id,
    writeTranscript: transcriptPrinter(join(sessions, latest), 'Muse'),
    install: async ({ force, home = homedir(), env = process.env }) => {
      const target = join(dataHome(home, env), 'muse', 'sessions')
      const paths = [join(target, sessionDir)]
      await copyTree(join(sessions, sessionDir), paths[0], force, (file) => MUSE_RUNTIME_FILES.test(file))
      if (await copyTree(join(sessions, view), join(target, view), force)) paths.push(join(target, view))
      return { paths, command: ['muse', 'resume', id], env: {} }
    },
  }
}

const DETECTORS = [claude, codex, muse, antigravity, opencode]

export const detectNativeSession = async (root: string): Promise<NativeSession | undefined> => {
  for (const detect of DETECTORS) {
    const session = await detect(root)
    if (session) return session
  }
  return undefined
}

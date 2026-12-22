import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  SessionExistsError,
  claudeProjectDirName,
  detectNativeSession,
} from '../../../../src/commands/agents/native-sessions/index.js'

const CLAUDE_ID = '3172c1da-c1da-4dcd-a42b-93ea1b491c4c'
const CODEX_ID = '01a255f3-271e-76e3-81ad-b95a557ff562'
const AGY_ID = '06cac815-0552-453f-ae2d-9ccfee53c855'
const MUSE_ID = '01a2562f-5877-77f3-bf50-cbce27122ac5'

let root: string
let home: string
let cwd: string

const put = async (path: string, content: string | Buffer) => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), content)
}

const jsonl = (...lines: object[]) => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`

const detect = async () => {
  const session = await detectNativeSession(root)
  if (!session) throw new Error('No session detected')
  return session
}

const capture = async (write: (out: PassThrough) => Promise<void>) => {
  const out = new PassThrough()
  const chunks: Buffer[] = []
  out.on('data', (chunk: Buffer) => chunks.push(chunk))
  await write(out)
  return Buffer.concat(chunks).toString()
}

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), 'native-sessions-'))
  root = join(base, 'archive')
  home = join(base, 'home')
  cwd = join(base, 'project')
  await mkdir(cwd, { recursive: true })
})

afterEach(async () => {
  await rm(dirname(root), { recursive: true, force: true })
})

describe('claude', () => {
  const transcript = jsonl(
    { type: 'user', timestamp: '2026-01-01T10:00:00.000Z', message: { content: 'Add a page' } },
    { type: 'assistant', timestamp: '2026-01-01T10:01:00.000Z' },
  )

  beforeEach(async () => {
    await put(`projects/-opt-build-repo/${CLAUDE_ID}.jsonl`, transcript)
    await put(`projects/-opt-build-repo/${CLAUDE_ID}/subagents/agent-1.jsonl`, '{}\n')
    await put('projects/-opt-build-repo/memory/MEMORY.md', 'runner memory')
  })

  test('installs the conversation under this directory and resumes it by id', async () => {
    const session = await detect()
    expect(session).toMatchObject({ agent: 'claude', id: CLAUDE_ID })

    const installed = await session.install({ cwd, runId: 'run_1', home, env: {} })
    const project = join(home, '.claude', 'projects', claudeProjectDirName(await realpath(cwd)))
    expect(installed).toEqual({
      paths: [join(project, `${CLAUDE_ID}.jsonl`), join(project, CLAUDE_ID)],
      command: ['claude', '--resume', CLAUDE_ID],
      env: {},
    })
    expect(await readFile(join(project, `${CLAUDE_ID}.jsonl`), 'utf8')).toBe(transcript)
    expect(await readFile(join(project, CLAUDE_ID, 'subagents', 'agent-1.jsonl'), 'utf8')).toBe('{}\n')
    await expect(readFile(join(project, 'memory', 'MEMORY.md'))).rejects.toThrow()
  })

  test('honours CLAUDE_CONFIG_DIR', async () => {
    const configDir = join(home, 'custom')
    const installed = await (
      await detect()
    ).install({
      cwd,
      runId: 'run_1',
      home,
      env: { CLAUDE_CONFIG_DIR: configDir },
    })
    expect(installed.paths[0].startsWith(join(configDir, 'projects'))).toBe(true)
  })

  test('picks the most recent conversation when there are several', async () => {
    const older = '00000000-0000-4000-8000-000000000000'
    await put(`projects/-opt-build-repo/${older}.jsonl`, jsonl({ timestamp: '2025-01-01T00:00:00.000Z' }))
    expect((await detectNativeSession(root))?.id).toBe(CLAUDE_ID)
  })

  test('leaves a local copy that differs alone unless forced', async () => {
    const session = await detect()
    const { paths } = await session.install({ cwd, runId: 'run_1', home, env: {} })
    await session.install({ cwd, runId: 'run_1', home, env: {} })

    await writeFile(paths[0], `${transcript}{"type":"user","message":{"content":"local turn"}}\n`)
    await expect(session.install({ cwd, runId: 'run_1', home, env: {} })).rejects.toThrow(SessionExistsError)
    await session.install({ cwd, runId: 'run_1', home, env: {}, force: true })
    expect(await readFile(paths[0], 'utf8')).toBe(transcript)
  })

  test('handles a transcript too long to spread into one call', async () => {
    const entry = JSON.stringify({ type: 'progress', timestamp: '2025-06-01T00:00:00.000Z' })
    await put(`projects/-opt-build-repo/${CLAUDE_ID}.jsonl`, `${Array(200_000).fill(entry).join('\n')}\n${transcript}`)
    expect((await detect()).id).toBe(CLAUDE_ID)
  })

  test('prints the transcript as is', async () => {
    const session = await detect()
    expect(await capture((out) => session.writeTranscript(out))).toBe(transcript)
  })
})

describe('codex', () => {
  const rollout = `sessions/2026/01/01/rollout-2026-01-01T10-00-00-${CODEX_ID}.jsonl`

  beforeEach(async () => {
    await put(
      rollout,
      jsonl(
        {
          timestamp: '2026-01-01T10:00:00.000Z',
          type: 'session_meta',
          payload: { id: CODEX_ID, model_provider: 'proxy' },
        },
        {
          timestamp: '2026-01-01T10:00:01.000Z',
          type: 'event_msg',
          payload: { thread_settings: { model: 'gpt', model_provider_id: 'proxy' } },
        },
      ),
    )
    await put('other/file', 'unrelated')
  })

  test('installs the rollout for the local provider and resumes it by id', async () => {
    const session = await detect()
    expect(session).toMatchObject({ agent: 'codex', id: CODEX_ID })

    const installed = await session.install({ cwd, runId: 'run_1', home, env: {} })
    expect(installed).toEqual({
      paths: [join(home, '.codex', rollout)],
      command: ['codex', 'resume', CODEX_ID],
      env: {},
    })
    const content = await readFile(installed.paths[0], 'utf8')
    expect(content).not.toContain('proxy')
    expect(content).toContain('"model_provider":"openai"')
    expect(content).toContain('"model_provider_id":"openai"')
  })

  test('honours CODEX_HOME', async () => {
    const installed = await (
      await detect()
    ).install({
      cwd,
      runId: 'run_1',
      home,
      env: { CODEX_HOME: join(home, 'codex') },
    })
    expect(installed.paths[0]).toBe(join(home, 'codex', rollout))
  })
})

describe('antigravity', () => {
  test('installs the conversation and its brain, and prints the transcript', async () => {
    await put(`conversations/${AGY_ID}.db`, Buffer.from('sqlite'))
    await put(`brain/${AGY_ID}/.system_generated/logs/transcript_full.jsonl`, '{"step":1}\n')

    const session = await detect()
    expect(session).toMatchObject({ agent: 'antigravity', id: AGY_ID })

    const installed = await session.install({ cwd, runId: 'run_1', home, env: {} })
    const agyHome = join(home, '.gemini', 'antigravity-cli')
    expect(installed).toEqual({
      paths: [join(agyHome, 'conversations', `${AGY_ID}.db`), join(agyHome, 'brain', AGY_ID)],
      command: ['agy', '--conversation', AGY_ID],
      env: {},
    })
    expect(await capture((out) => session.writeTranscript(out))).toBe('{"step":1}\n')
  })
})

describe('opencode', () => {
  beforeEach(async () => {
    await mkdir(root, { recursive: true })
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(root, 'opencode.db'))
    db.exec(`
      CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, permission TEXT, time_updated INTEGER);
      CREATE TABLE project (id TEXT, worktree TEXT);
      INSERT INTO project VALUES ('prj_1', '/opt/build/repo');
      CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
      INSERT INTO session VALUES ('ses_old', NULL, '/opt/build/repo', NULL, 1), ('ses_main', NULL, '/opt/build/repo', '[{"permission":"question","action":"deny"}]', 2), ('ses_child', 'ses_main', '/opt/build/repo', NULL, 3);
      INSERT INTO message VALUES ('msg_1', 'ses_main', 1, '{"role":"user"}'), ('msg_2', 'ses_main', 2, '{"role":"assistant"}');
      INSERT INTO part VALUES ('prt_1', 'msg_1', 'ses_main', 1, '{"type":"text","text":"Add a page"}');
    `)
    db.close()
  })

  test('keeps the database separate from the local one, moves the session here without the run’s permission rules, and points OpenCode at it', async () => {
    const session = await detect()
    expect(session).toMatchObject({ agent: 'opencode', id: 'ses_main' })

    const installed = await session.install({ cwd, runId: 'run_1', home, env: {} })
    const database = join(home, '.local', 'share', 'opencode', 'netlify-agent-runs', 'run_1.db')
    expect(installed).toEqual({
      paths: [database],
      command: ['opencode', '--session', 'ses_main'],
      env: { OPENCODE_DB: database },
    })

    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(database)
    const local = await realpath(cwd)
    expect(db.prepare('SELECT DISTINCT directory, permission FROM session').all()).toEqual([
      { directory: local, permission: null },
    ])
    expect(db.prepare('SELECT worktree FROM project').get()).toEqual({ worktree: local })
    db.close()

    expect(await (await detect()).install({ cwd, runId: 'run_1', home, env: {} })).toEqual(installed)
  })

  test('prints each message with its parts as a JSON line', async () => {
    const session = await detect()
    const lines = (await capture((out) => session.writeTranscript(out)))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)
    expect(lines).toEqual([
      { id: 'msg_1', role: 'user', parts: [{ type: 'text', text: 'Add a page' }] },
      { id: 'msg_2', role: 'assistant', parts: [] },
    ])
  })
})

describe('muse', () => {
  const sessionDir = `sessions/2026/01/01/${MUSE_ID}`

  beforeEach(async () => {
    await put(`sessions/2025/12/31/01a1ffff-0000-7000-8000-000000000000/session.jsonl`, '{"old":true}\n')
    await put(`${sessionDir}/session.jsonl`, '{"schema_version":1}\n')
    await put(`${sessionDir}/tool-outputs/call/tool_patch.json`, '{}')
    await put(`${sessionDir}/.session.lock`, '')
    await put(`sessions/.msp-view-v1/${MUSE_ID}/HEAD.json`, '{}')
  })

  test('installs the latest session and its view without the runner lock, and resumes it by id', async () => {
    const session = await detect()
    expect(session).toMatchObject({ agent: 'muse', id: MUSE_ID })

    const installed = await session.install({ cwd, runId: 'run_1', home, env: {} })
    const sessions = join(home, '.local', 'share', 'muse', 'sessions')
    expect(installed).toEqual({
      paths: [join(sessions, '2026', '01', '01', MUSE_ID), join(sessions, '.msp-view-v1', MUSE_ID)],
      command: ['muse', 'resume', MUSE_ID],
      env: {},
    })
    expect(await readFile(join(installed.paths[0], 'tool-outputs', 'call', 'tool_patch.json'), 'utf8')).toBe('{}')
    await expect(readFile(join(installed.paths[0], '.session.lock'))).rejects.toThrow()
    expect(await capture((out) => session.writeTranscript(out))).toBe('{"schema_version":1}\n')
  })

  test('honours XDG_DATA_HOME', async () => {
    const installed = await (
      await detect()
    ).install({ cwd, runId: 'run_1', home, env: { XDG_DATA_HOME: join(home, 'data') } })
    expect(installed.paths[0].startsWith(join(home, 'data', 'muse', 'sessions'))).toBe(true)
  })
})

test('returns nothing for an archive it does not recognise', async () => {
  await put('sessions/unknown.txt', 'x')
  expect(await detectNativeSession(root)).toBeUndefined()
})

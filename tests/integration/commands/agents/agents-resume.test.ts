import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type express from 'express'
import { describe, expect, test } from 'vitest'

import { claudeProjectDirName } from '../../../../src/commands/agents/native-sessions/index.js'
import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import { mockAgentRunner, mockSessionDone, mockSessionListEntry, mockSiteInfo } from './fixtures.js'
import { createZip } from './zip.js'

const CLAUDE_ID = '3172c1da-c1da-4dcd-a42b-93ea1b491c4c'

const transcript = `${[
  { type: 'user', timestamp: '2024-01-15T10:30:00.000Z', message: { content: 'Add a contact page' } },
  { type: 'assistant', timestamp: '2024-01-15T10:31:00.000Z', message: { content: 'Added it.' } },
]
  .map((line) => JSON.stringify(line))
  .join('\n')}\n`

const archive = createZip({ [`projects/-opt-build-repo/${CLAUDE_ID}.jsonl`]: transcript })

const routesFor = ({ saved = true }: { saved?: boolean } = {}) => [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: mockAgentRunner },
  { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(mockSessionDone)] },
  { path: 'agent_runners/agent_runner_id/sessions/session_done', response: mockSessionDone },
  saved
    ? {
        path: 'agent_runners/agent_runner_id/sessions/session_done/native_session',
        response: (req: express.Request, res: express.Response) => {
          res.json({ download_url: `http://${req.get('host') ?? ''}/api/v1/blobs/native_session.zip` })
        },
      }
    : {
        path: 'agent_runners/agent_runner_id/sessions/session_done/native_session',
        status: 404,
        response: { reason: 'native_session_blob_missing' },
      },
  {
    path: 'blobs/native_session.zip',
    response: (_req: express.Request, res: express.Response) => {
      res.type('application/zip').send(archive)
    },
  },
]

describe('agents:resume command', () => {
  test('saves the conversation where the agent looks for it and prints how to resume it', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const configDir = join(builder.directory, '.claude-home')
      await withMockApi(routesFor(), async ({ apiUrl }) => {
        const result = (await callCli(
          ['agents:resume', 'agent_runner_id', '--json'],
          getCLIOptions({ apiUrl, builder, env: { CLAUDE_CONFIG_DIR: configDir } }),
          true,
        )) as Record<string, unknown>

        const saved = join(
          configDir,
          'projects',
          claudeProjectDirName(await realpath(builder.directory)),
          `${CLAUDE_ID}.jsonl`,
        )
        expect(result).toEqual({
          run_id: 'agent_runner_id',
          session_id: 'session_done',
          agent: 'claude',
          native_session_id: CLAUDE_ID,
          installed: [saved],
          resume_command: `claude --resume ${CLAUDE_ID}`,
          resume_shell: process.platform === 'win32' ? 'powershell' : 'sh',
        })
        expect(await readFile(saved, 'utf8')).toBe(transcript)

        const output = (await callCli(
          ['agents:resume', 'agent_runner_id'],
          getCLIOptions({ apiUrl, builder, env: { CLAUDE_CONFIG_DIR: configDir } }),
        )) as string
        expect(output).toContain(`Resume it: claude --resume ${CLAUDE_ID}`)
      })
    })
  })

  test('--stdout prints the transcript, and --output saves the raw files without replacing edited ones', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(), async ({ apiUrl }) => {
        const printed = (await callCli(
          ['agents:resume', 'agent_runner_id', '--stdout'],
          getCLIOptions({ apiUrl, builder }),
        )) as string
        expect(printed).toBe(transcript.trimEnd())

        const exported = join(builder.directory, 'session', 'projects', '-opt-build-repo', `${CLAUDE_ID}.jsonl`)
        await callCli(['agents:resume', 'agent_runner_id', '--output', 'session'], getCLIOptions({ apiUrl, builder }))
        expect(await readFile(exported, 'utf8')).toBe(transcript)

        await callCli(['agents:resume', 'agent_runner_id', '--output', 'session'], getCLIOptions({ apiUrl, builder }))
        await writeFile(exported, 'edited')
        await expect(
          callCli(['agents:resume', 'agent_runner_id', '--output', 'session'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('Pass --force')
        expect(await readFile(exported, 'utf8')).toBe('edited')

        await callCli(
          ['agents:resume', 'agent_runner_id', '--output', 'session', '--force'],
          getCLIOptions({ apiUrl, builder }),
        )
        expect(await readFile(exported, 'utf8')).toBe(transcript)
      })
    })
  })

  test('explains when the run has no saved conversation', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor({ saved: false }), async ({ apiUrl }) => {
        await expect(callCli(['agents:resume', 'agent_runner_id'], getCLIOptions({ apiUrl, builder }))).rejects.toThrow(
          'Agent run agent_runner_id has no saved conversation.',
        )
      })
    })
  })
})

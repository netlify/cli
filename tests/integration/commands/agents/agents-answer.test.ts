import { describe, expect, test } from 'vitest'

import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import {
  mockAgentRunner,
  mockSessionAwaitingInput,
  mockSessionDone,
  mockSessionListEntry,
  mockSiteInfo,
} from './fixtures.js'

const routesFor = (session: typeof mockSessionAwaitingInput | typeof mockSessionDone) => [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: mockAgentRunner },
  { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(session)] },
  { path: `agent_runners/agent_runner_id/sessions/${session.id}`, response: session },
  {
    path: `agent_runners/agent_runner_id/sessions/${session.id}/answers`,
    method: 'POST' as const,
    response: { ok: true },
  },
]

const answerRequests = (requests: { path: string; body: unknown }[]) =>
  requests.filter((request) => request.path.endsWith('/answers'))

describe('agents:answer command', () => {
  test('sends one answer per question to the pending interaction', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        const output = (await callCli(
          ['agents:answer', 'agent_runner_id', 'Custom amount'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toContain('Answer sent')
        expect(answerRequests(requests)).toEqual([
          expect.objectContaining({ body: { refId: 'ref_1', response: ['Custom amount'] } }),
        ])
      })
    })
  })

  test('skips with an instruction', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:answer', 'agent_runner_id', '--skip', '--instruction', 'Use Netlify Forms'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(answerRequests(requests)[0].body).toEqual({
          refId: 'ref_1',
          skipped: true,
          instruction: 'Use Netlify Forms',
        })
      })
    })
  })

  test('prints the questions and exits 4 when it cannot prompt', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        const error = (await callCli(
          ['agents:answer', 'agent_runner_id', '--json'],
          getCLIOptions({ apiUrl, builder }),
        ).catch((error_: unknown) => error_)) as { exitCode: number; stdout: string }

        expect(error.exitCode).toBe(4)
        expect(JSON.parse(error.stdout)).toMatchObject({
          ref_id: 'ref_1',
          questions: [{ question: 'Which amounts should the gift card page offer?' }],
        })
        expect(answerRequests(requests)).toHaveLength(0)
      })
    })
  })

  test('rejects a wrong number of answers as a usage error', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        const error = (await callCli(
          ['agents:answer', 'agent_runner_id', 'one', 'two'],
          getCLIOptions({ apiUrl, builder }),
        ).catch((error_: unknown) => error_)) as { exitCode: number; stderr: string }

        expect(error.exitCode).toBe(2)
        expect(error.stderr).toContain('asked 1 question(s) but 2 answer(s) were given')
        expect(answerRequests(requests)).toHaveLength(0)
      })
    })
  })

  test('fails when the agent is not waiting for an answer', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl }) => {
        await expect(
          callCli(['agents:answer', 'agent_runner_id', 'yes'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('The agent is not waiting for an answer (session session_done is done)')
      })
    })
  })
})

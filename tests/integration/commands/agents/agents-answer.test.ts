import { describe, expect, test } from 'vitest'

import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import {
  mockAgentRunner,
  mockQuestionInteraction,
  mockSessionAwaitingInput,
  mockSessionDone,
  mockSessionListEntry,
  mockSiteInfo,
} from './fixtures.js'

const routesFor = (session: { id: string; steps?: unknown }) => [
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
          ['agents:answer', 'agent_runner_id', 'Name, email and message'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toContain('Answer sent')
        expect(answerRequests(requests)).toEqual([
          expect.objectContaining({ body: { refId: 'ref_1', response: ['Name, email and message'] } }),
        ])
      })
    })
  })

  test('takes answers that look like options after --', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        await callCli(['agents:answer', 'agent_runner_id', '--', '--skip'], getCLIOptions({ apiUrl, builder }))

        expect(answerRequests(requests)[0].body).toEqual({ refId: 'ref_1', response: ['--skip'] })
      })
    })
  })

  test('skips with an instruction', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:answer', 'agent_runner_id', '--skip', '--instruction', 'Use your best judgement'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(answerRequests(requests)[0].body).toEqual({
          refId: 'ref_1',
          skipped: true,
          instruction: 'Use your best judgement',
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
          questions: [{ question: 'Which fields should the contact form have?' }],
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

  test('--wait keeps following while the answer is still being registered, then exits 0', async (t) => {
    let reads = 0
    const routes = routesFor(mockSessionAwaitingInput).map((route) =>
      route.path === 'agent_runners/agent_runner_id/sessions/session_waiting'
        ? {
            ...route,
            response: (_req: unknown, res: { json: (body: unknown) => void }) => {
              reads += 1
              res.json(reads <= 2 ? mockSessionAwaitingInput : { ...mockSessionDone, id: 'session_waiting' })
            },
          }
        : route,
    )

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(
          ['agents:answer', 'agent_runner_id', 'Name and email', '--wait'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(reads).toBe(3)
        expect(output).toContain('Answer sent. Following the agent')
        expect(output).toContain('Added a contact page at /contact.')
      })
    })
  })

  test('parses "-" as a skipped question and a JSON array for a multi-select question', async (t) => {
    const session = {
      ...mockSessionAwaitingInput,
      interactions: {
        ref_1: {
          ...mockQuestionInteraction,
          payload: [
            { question: 'Anything else?' },
            { question: 'Where should submissions go?', multiSelect: true, options: [{ label: 'Email' }] },
          ],
        },
      },
    }

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(session), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:answer', 'agent_runner_id', '-', '["Email","Dashboard"]'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(answerRequests(requests)[0].body).toEqual({ refId: 'ref_1', response: [null, ['Email', 'Dashboard']] })
      })
    })
  })

  test('requires --skip for interactions that are not questions', async (t) => {
    const session = {
      ...mockSessionAwaitingInput,
      interactions: { ref_1: { type: 'setup_request', status: 'pending', payload: {} } },
    }

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(session), async ({ apiUrl, requests }) => {
        await expect(
          callCli(['agents:answer', 'agent_runner_id', 'yes'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('which can only be skipped (--skip)')
        expect(answerRequests(requests)).toHaveLength(0)
      })
    })
  })

  test('points an authorization at the command that connects the service', async (t) => {
    const session = {
      ...mockSessionAwaitingInput,
      interactions: {
        ref_1: { type: 'authorization', status: 'pending', payload: { service: 'mailchimp', surface: 'runtime' } },
      },
    }

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(session), async ({ apiUrl, requests }) => {
        await expect(
          callCli(['agents:answer', 'agent_runner_id', 'yes'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow(
          'Connect it with netlify connectors:connect mailchimp --surface runtime, or skip it with --skip',
        )
        expect(answerRequests(requests)).toHaveLength(0)

        await expect(
          callCli(
            ['agents:answer', 'agent_runner_id', 'yes', '--project', 'site_id'],
            getCLIOptions({ apiUrl, builder }),
          ),
        ).rejects.toThrow('netlify connectors:connect mailchimp --surface runtime --project site_id')
      })
    })
  })
})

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

const newSession = { ...mockSessionDone, id: 'session_new', state: 'new', steps: [], interactions: {} }

const routesFor = (latest: typeof mockSessionAwaitingInput | typeof mockSessionDone) => [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: mockAgentRunner },
  { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(latest)] },
  { path: `agent_runners/agent_runner_id/sessions/${latest.id}`, response: latest },
  { path: 'agent_runners/agent_runner_id/sessions', method: 'POST' as const, response: newSession },
]

const createRequests = (requests: { path: string; method: string; body: unknown }[]) =>
  requests.filter((request) => request.method === 'POST' && request.path.endsWith('/sessions'))

describe('agents:follow-up command', () => {
  test('keeps the agent and model of the previous session', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl, requests }) => {
        const output = (await callCli(
          ['agents:follow-up', 'agent_runner_id', 'Add a footer to every page'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toContain('Follow-up sent to Claude')
        expect(createRequests(requests)[0].body).toEqual({
          prompt: 'Add a footer to every page',
          agent: 'claude',
          model: 'claude-opus-5-5',
        })
      })
    })
  })

  test('keeps --project in the command to follow the run', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl }) => {
        const output = (await callCli(
          ['agents:follow-up', 'agent_runner_id', 'Add a footer', '--project', 'site_id'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toContain('netlify agents:logs agent_runner_id --follow --project site_id')
      })
    })
  })

  test('sends ask-mode follow-ups with the continue alias', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:continue', 'agent_runner_id', '--ask', '--prompt', 'Which files did you change?'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(createRequests(requests)[0].body).toMatchObject({ prompt: 'Which files did you change?', mode: 'ask' })
      })
    })
  })

  test('points to agents:answer while the agent waits for an answer', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionAwaitingInput), async ({ apiUrl, requests }) => {
        await expect(
          callCli(['agents:follow-up', 'agent_runner_id', 'Do something else'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('netlify agents:answer agent_runner_id')
        expect(createRequests(requests)).toHaveLength(0)
      })
    })
  })

  test('requires a prompt when it cannot prompt for one', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl }) => {
        await expect(
          callCli(['agents:follow-up', 'agent_runner_id'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('A prompt is required')
      })
    })
  })

  test('--wait follows the new session until it finishes', async (t) => {
    const routes = [
      ...routesFor(mockSessionDone).filter((route) => route.path !== 'agent_runners/agent_runner_id'),
      { path: 'agent_runners/agent_runner_id', response: { ...mockAgentRunner, has_result_diff: true } },
      {
        path: 'agent_runners/agent_runner_id/sessions/session_new',
        response: { ...mockSessionDone, id: 'session_new' },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(
          ['agents:follow-up', 'agent_runner_id', 'Add a footer', '--wait'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toContain('Following the agent')
        expect(output).toContain('Session session_new: DONE')
        expect(output).toContain('netlify agents:diff agent_runner_id')
      })
    })
  })

  test('refuses while the agent is still working', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor({ ...mockSessionDone, state: 'running' }), async ({ apiUrl, requests }) => {
        await expect(
          callCli(['agents:follow-up', 'agent_runner_id', 'Add a footer'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('netlify agents:logs agent_runner_id --follow')
        expect(createRequests(requests)).toHaveLength(0)
      })
    })
  })

  test('drops the previous model when switching agents', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:follow-up', 'agent_runner_id', 'Add a footer', '--agent', 'codex'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(createRequests(requests)[0].body).toEqual({ prompt: 'Add a footer', agent: 'codex' })
      })
    })
  })

  test('keeps the previous model when the same agent is passed again', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl, requests }) => {
        await callCli(
          ['agents:follow-up', 'agent_runner_id', 'Add a footer', '--agent', 'claude'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(createRequests(requests)[0].body).toEqual({
          prompt: 'Add a footer',
          agent: 'claude',
          model: 'claude-opus-5-5',
        })
      })
    })
  })

  test('rejects an unknown agent', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routesFor(mockSessionDone), async ({ apiUrl, requests }) => {
        await expect(
          callCli(
            ['agents:follow-up', 'agent_runner_id', 'Add a footer', '--agent', 'nope'],
            getCLIOptions({ apiUrl, builder }),
          ),
        ).rejects.toThrow('Invalid agent')
        expect(createRequests(requests)).toHaveLength(0)
      })
    })
  })
})

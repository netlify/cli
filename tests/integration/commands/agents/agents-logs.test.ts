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

const baseRoutes = [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: mockAgentRunner },
]

describe('agents:logs command', () => {
  test('reads steps from the session itself, because the session list omits them', async (t) => {
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(mockSessionDone)] },
      { path: 'agent_runners/agent_runner_id/sessions/session_done', response: mockSessionDone },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(['agents:logs', 'agent_runner_id'], getCLIOptions({ apiUrl, builder }))) as string

        expect(output).toContain('Run command `cat index.html`')
        expect(output).toContain('<!doctype html>')
        expect(output).toContain('Adding the contact page now.')
        expect(output).toContain('Added a contact page at /contact.')
        expect(output).toContain('netlify agents:pull agent_runner_id')
      })
    })
  })

  test('outputs the steps as JSON', async (t) => {
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions/session_done', response: mockSessionDone },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(
          ['agents:logs', 'agent_runner_id', '--session', 'session_done', '--json'],
          getCLIOptions({ apiUrl, builder }),
          true,
        )) as { session_id: string; state: string; steps: unknown[] }

        expect(output.session_id).toBe('session_done')
        expect(output.state).toBe('done')
        expect(output.steps).toHaveLength(mockSessionDone.steps.length)
      })
    })
  })

  test('--follow streams new steps and exits 4 when the agent asks a question', async (t) => {
    let polls = 0
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(mockSessionAwaitingInput)] },
      {
        path: 'agent_runners/agent_runner_id/sessions/session_waiting',
        response: (_req: unknown, res: { json: (body: unknown) => void }) => {
          polls += 1
          res.json(
            polls === 1
              ? {
                  ...mockSessionAwaitingInput,
                  state: 'running',
                  steps: mockSessionAwaitingInput.steps.slice(0, 1),
                  interactions: {},
                }
              : mockSessionAwaitingInput,
          )
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const error = (await callCli(
          ['agents:logs', 'agent_runner_id', '--follow'],
          getCLIOptions({ apiUrl, builder }),
        ).catch((error_: unknown) => error_)) as { exitCode: number; stdout: string }

        expect(error.exitCode).toBe(4)
        expect(error.stdout).toContain('Which amounts should the gift card page offer?')
        expect(error.stdout).toContain('netlify agents:answer agent_runner_id "€25, €50, €100"')
        expect(error.stdout.match(/Configuring environment/g)).toHaveLength(1)
      })
    })
  })
})

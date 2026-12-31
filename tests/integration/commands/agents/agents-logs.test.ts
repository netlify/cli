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
        expect(output).toContain('netlify agents:diff agent_runner_id')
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
        expect(error.stdout).toContain('Which fields should the contact form have?')
        expect(error.stdout).toContain('netlify agents:answer agent_runner_id "Name and email"')
        expect(error.stdout.match(/Configuring environment/g)).toHaveLength(1)
      })
    })
  })

  test('names the command that connects a service the agent waits for, with the project it was given', async (t) => {
    const session = {
      ...mockSessionAwaitingInput,
      interactions: { ref_1: { type: 'authorization', status: 'pending', payload: { service: 'mailchimp' } } },
    }
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(session)] },
      { path: 'agent_runners/agent_runner_id/sessions/session_waiting', response: session },
    ]
    const connect = 'netlify connectors:connect mailchimp --surface agent --project site_id'

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const options = getCLIOptions({ apiUrl, builder })

        expect(await callCli(['agents:logs', 'agent_runner_id', '--project', 'site_id'], options)).toContain(connect)

        const followed = (await callCli(
          ['agents:logs', 'agent_runner_id', '--follow', '--project', 'site_id'],
          options,
        ).catch((error_: unknown) => error_)) as { stdout: string }
        expect(followed.stdout).toContain(connect)
      })
    })
  })

  test('--follow --json streams NDJSON steps and exits 0 when the agent finishes', async (t) => {
    let reads = 0
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(mockSessionDone)] },
      {
        path: 'agent_runners/agent_runner_id/sessions/session_done',
        response: (_req: unknown, res: { json: (body: unknown) => void }) => {
          reads += 1
          res.json(
            reads === 1
              ? { ...mockSessionDone, state: 'running', steps: mockSessionDone.steps.slice(0, 1) }
              : mockSessionDone,
          )
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(
          ['agents:logs', 'agent_runner_id', '--follow', '--json'],
          getCLIOptions({ apiUrl, builder }),
        )) as string
        const lines = output.split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)

        expect(lines.filter((line) => line.type === 'step').map((line) => line.index)).toEqual([0, 1, 2, 3])
        expect(lines[0]).toEqual({
          type: 'step',
          session_id: 'session_done',
          index: 0,
          step: { title: 'Environment ready', category: 'environment', type: 'ready' },
        })
        expect(lines.at(-1)).toEqual({
          type: 'stopped',
          session_id: 'session_done',
          state: 'done',
          interrupt_reason: null,
          result: 'Added a contact page at /contact.',
          pending_interaction: null,
        })
      })
    })
  })

  test('--follow explains an interruption and exits 1', async (t) => {
    const interrupted = {
      ...mockSessionDone,
      state: 'interrupted',
      interrupt_reason: 'credit_reserve',
      result: undefined,
    }
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(interrupted)] },
      { path: 'agent_runners/agent_runner_id/sessions/session_done', response: interrupted },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const error = (await callCli(
          ['agents:logs', 'agent_runner_id', '--follow'],
          getCLIOptions({ apiUrl, builder }),
        ).catch((error_: unknown) => error_)) as { exitCode: number; stdout: string }

        expect(error.exitCode).toBe(1)
        expect(error.stdout).toContain('INTERRUPTED')
        expect(error.stdout).toContain('The team ran out of credits.')
        expect(error.stdout).not.toContain('Next:')
      })
    })
  })

  test('clips long command output unless --full', async (t) => {
    const output20 = Array.from({ length: 20 }, (_, index) => `line ${(index + 1).toString()}`).join('\n')
    const session = {
      ...mockSessionDone,
      steps: [{ title: 'Run `npm test`', message: output20, category: 'run-command' }],
    }
    const routes = [...baseRoutes, { path: 'agent_runners/agent_runner_id/sessions/session_done', response: session }]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const args = ['agents:logs', 'agent_runner_id', '--session', 'session_done']
        const clipped = (await callCli(args, getCLIOptions({ apiUrl, builder }))) as string
        const full = (await callCli([...args, '--full'], getCLIOptions({ apiUrl, builder }))) as string

        expect(clipped).toContain('12 more lines (use --full)')
        expect(clipped).not.toContain('line 20')
        expect(full).toContain('line 20')
        expect(full).not.toContain('use --full')
      })
    })
  })

  test('--follow fails clearly when the API stops answering', async (t) => {
    let reads = 0
    const running = { ...mockSessionDone, state: 'running' }
    const routes = [
      ...baseRoutes,
      { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(running)] },
      {
        path: 'agent_runners/agent_runner_id/sessions/session_done',
        response: (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
          reads += 1
          if (reads === 1) res.status(200).json(running)
          else res.status(403).json({ message: 'Forbidden' })
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        await expect(
          callCli(['agents:logs', 'agent_runner_id', '--follow'], getCLIOptions({ apiUrl, builder })),
        ).rejects.toThrow('Lost track of the agent run')
      })
    })
  })
})

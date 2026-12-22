import type express from 'express'
import execa from 'execa'
import { describe, expect, test } from 'vitest'

import { callCli } from '../../utils/call-cli.js'
import { cliPath } from '../../utils/cli-path.js'
import { getCLIOptions, withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import { mockAgentRunner, mockSiteInfo } from './fixtures.js'

const contactDiff = `diff --git a/contact.html b/contact.html
new file mode 100644
--- /dev/null
+++ b/contact.html
@@ -0,0 +1 @@
+<h1>Contact</h1>
`

const styleDiff = `diff --git a/style.css b/style.css
--- a/style.css
+++ b/style.css
@@ -1 +1,2 @@
 body{margin:0}
+form{display:grid}
`

const baseRoutes = [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: mockAgentRunner },
]

describe('agents:diff command', () => {
  test('prints the whole run as one plain patch, across pages', async (t) => {
    const routes = [
      ...baseRoutes,
      {
        path: 'agent_runners/agent_runner_id/diff',
        response: (req: express.Request, res: express.Response) => {
          const page = req.query.page === '2' ? 2 : 1
          if (page === 1)
            res.set('Link', '<https://api.netlify.com/api/v1/agent_runners/agent_runner_id/diff?page=2>; rel="next"')
          res.type('text/plain').send(page === 1 ? contactDiff : styleDiff)
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output = (await callCli(['agents:diff', 'agent_runner_id'], getCLIOptions({ apiUrl, builder }))) as string

        expect(output).toBe(`${contactDiff}${styleDiff}`.trimEnd())
      })
    })
  })

  test('prints one session with --session', async (t) => {
    const routes = [
      ...baseRoutes,
      {
        path: 'agent_runners/agent_runner_id/sessions/session_done/diff/result',
        response: (_req: express.Request, res: express.Response) => {
          res.type('text/plain').send(styleDiff)
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl, requests }) => {
        const output = (await callCli(
          ['agents:diff', 'agent_runner_id', '--session', 'session_done'],
          getCLIOptions({ apiUrl, builder }),
        )) as string

        expect(output).toBe(styleDiff.trimEnd())
        expect(requests.some((request) => request.path.endsWith('/agent_runners/agent_runner_id/diff'))).toBe(false)
      })
    })
  })

  test('says so on stderr when the run changed nothing, keeping a piped patch empty', async (t) => {
    const routes = [...baseRoutes, { path: 'agent_runners/agent_runner_id/diff', status: 404, response: {} }]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const { stdout, stderr } = await execa.node(
          cliPath,
          ['agents:diff', 'agent_runner_id'],
          getCLIOptions({ apiUrl, builder }),
        )

        expect(stdout).toBe('')
        expect(stderr).toContain('This agent run changed no files.')

        const silent = await execa.node(
          cliPath,
          ['agents:diff', 'agent_runner_id', '--silent'],
          getCLIOptions({ apiUrl, builder }),
        )
        expect(silent.stdout).toBe('')
        expect(silent.stderr).not.toContain('changed no files')
      })
    })
  })

  test('fails for an unknown run', async (t) => {
    const routes = [
      ...baseRoutes.slice(0, 4),
      { path: 'agent_runners/missing', status: 404, response: {} },
      { path: 'agent_runners/missing/diff', status: 404, response: {} },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        await expect(callCli(['agents:diff', 'missing'], getCLIOptions({ apiUrl, builder }))).rejects.toThrow(
          'Agent run not found: missing',
        )
      })
    })
  })

  test('outputs the diff as JSON', async (t) => {
    const routes = [
      ...baseRoutes,
      {
        path: 'agent_runners/agent_runner_id/sessions/session_done/diff/result',
        response: (_req: express.Request, res: express.Response) => {
          res.type('text/plain').send(styleDiff)
        },
      },
    ]

    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      await withMockApi(routes, async ({ apiUrl }) => {
        const output: unknown = await callCli(
          ['agents:diff', 'agent_runner_id', '--session', 'session_done', '--json'],
          getCLIOptions({ apiUrl, builder }),
          true,
        )

        expect(output).toEqual({ run_id: 'agent_runner_id', session_id: 'session_done', diff: styleDiff })
      })
    })
  })
})

import { describe, expect, test, type TestContext } from 'vitest'

import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, withMockApi, type MockApi, type Route } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'

const CONNECTIONS_PATH = 'sites/site_id/connections'

const siteInfo = {
  admin_url: 'https://app.netlify.com/projects/site-name/overview',
  ssl_url: 'https://site-name.netlify.app/',
  id: 'site_id',
  name: 'site-name',
}

const connectedAt = '2026-12-01T10:00:00.000Z'
const mine = { connected: true, external_label: 'me@example.com', connected_at: connectedAt }
const teams = { connected: true, external_label: 'team@example.com', connected_at: connectedAt }

const connections = [
  {
    service: 'airtable',
    name: 'Airtable',
    connected: false,
    surfaces: [
      { name: 'agent', auth: 'oauth', connected: false },
      { name: 'runtime', auth: 'oauth', ...teams },
    ],
  },
  {
    service: 'resend',
    name: 'Resend',
    connected: false,
    surfaces: [
      { name: 'agent', auth: 'token', connected: false },
      { name: 'runtime', auth: 'token', connected: false },
    ],
  },
  { service: 'figma', name: 'Figma', ...mine },
  {
    service: 'linear',
    name: 'Linear',
    ...mine,
    surfaces: [
      { name: 'agent', ...mine },
      { name: 'runtime', ...teams },
    ],
  },
]

const userConnections = [
  {
    connection_id: 'conn_1',
    service: 'figma',
    name: 'Figma',
    external_label: 'me@example.com',
    connected_at: connectedAt,
    needs_reconsent: false,
    used_in: [
      { team: { id: 'team_1', name: 'Team' }, projects: [{ id: 'site_id', name: 'site-name' }], hidden_count: 1 },
    ],
  },
  { connection_id: 'conn_2', service: 'github', name: 'GitHub', external_label: 'work', needs_reconsent: true },
  { connection_id: 'conn_3', service: 'github', name: 'GitHub', external_label: 'personal' },
]

const baseRoutes: Route[] = [
  { path: 'sites/site_id', response: siteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
]

const routes: Route[] = [
  ...baseRoutes,
  { path: CONNECTIONS_PATH, response: { connections } },
  { path: `${CONNECTIONS_PATH}/:service/runtime`, method: 'DELETE', status: 204 },
  { path: `${CONNECTIONS_PATH}/:service`, method: 'DELETE', status: 204 },
  { path: 'user/connections', response: { connections: userConnections } },
  { path: 'user/connections/:connection_id', method: 'DELETE', status: 204 },
]

const outsideProject = { NETLIFY_SITE_ID: undefined }
const pageUrl = (service: string, surface: string) =>
  `https://app.example.com/projects/site-name/connections?connector=${service}&surface=${surface}&source=cli`

type Cli = (args: string[], parseJson?: boolean) => Promise<unknown>

const withCli = async (
  t: TestContext,
  handler: (cli: Cli, requests: MockApi['requests']) => Promise<void>,
  { env = {}, mockRoutes = routes }: { env?: Record<string, string | undefined>; mockRoutes?: Route[] } = {},
) => {
  await withSiteBuilder(t, async (builder) => {
    await builder.build()

    await withMockApi(
      mockRoutes,
      async ({ apiUrl, requests }) => {
        const options = getCLIOptions({
          apiUrl,
          builder,
          env: { BROWSER: 'none', NETLIFY_WEB_UI: 'https://app.example.com', ...env },
        })
        await handler((args, parseJson = false) => callCli(args, options, parseJson), requests)
      },
      true,
    )
  })
}

const deleted = (requests: MockApi['requests']) =>
  requests.filter(({ method }) => method === 'DELETE').map(({ path }) => path)

describe('connectors in a project', () => {
  test('connectors:list shows what agent runs and the live app use', async (t) => {
    await withCli(t, async (cli) => {
      const output = (await cli(['connectors:list'])) as string

      expect(output).toContain('Connectors of site-name')
      expect(output).toContain('airtable')
      expect(output).toContain('Live app')
      expect(output).toContain('team@example.com')
      expect(output).toContain('figma')
      expect(output).toContain('Agent runs')
      expect(output).not.toContain('resend')
    })
  })

  test('connectors:list --json has a row per connection', async (t) => {
    await withCli(t, async (cli) => {
      const account = (label: string) => ({ status: 'connected', account: label, connected_at: connectedAt })

      expect(await cli(['connectors:list', '--json'], true)).toEqual([
        { service: 'airtable', name: 'Airtable', surface: 'runtime', ...account('team@example.com') },
        { service: 'figma', name: 'Figma', surface: 'agent', ...account('me@example.com') },
        { service: 'linear', name: 'Linear', surface: 'agent', ...account('me@example.com') },
        { service: 'linear', name: 'Linear', surface: 'runtime', ...account('team@example.com') },
      ])
    })
  })

  test('connectors:list explains a project without connectors', async (t) => {
    await withCli(
      t,
      async (cli) => {
        await expect(cli(['connectors:list'])).rejects.toThrow("Connectors aren't available for this project.")
      },
      { mockRoutes: baseRoutes },
    )
  })

  test('connectors:connect prints the page to follow when no browser can open', async (t) => {
    await withCli(t, async (cli) => {
      const output = (await cli(['connectors:connect', 'resend', '--surface', 'runtime'])) as string

      expect(output).toContain(pageUrl('resend', 'runtime'))
      expect(output).toContain(
        'In the dialog that opens there, paste your Resend API key. Only a team owner can connect the live app.',
      )
      expect(output).toContain('netlify connectors:connect resend --surface runtime --check')
    })
  })

  test('connectors:connect says to sign in to a service that takes no key', async (t) => {
    await withCli(t, async (cli) => {
      expect(await cli(['connectors:connect', 'airtable', '--json'], true)).toMatchObject({
        user_next_steps: 'Open the URL. In the dialog that opens there, sign in to Airtable and approve access.',
      })
    })
  })

  test('connectors:connect points at the row of a connection that needs reconnecting', async (t) => {
    const linear = { service: 'linear', name: 'Linear', connected: true, needs_reconsent: true }

    await withCli(
      t,
      async (cli) => {
        expect(await cli(['connectors:connect', 'linear', '--json'], true)).toMatchObject({
          status: 'pending',
          user_next_steps:
            "Open the URL. In Linear's row there, choose Reconnect Linear, then sign in to Linear and approve access.",
        })
      },
      { mockRoutes: [...baseRoutes, { path: CONNECTIONS_PATH, response: { connections: [linear] } }] },
    )
  })

  test('connectors:connect says to enter credentials for a service that takes several', async (t) => {
    const snowflake = { service: 'snowflake', name: 'Snowflake', connected: false, auth: 'token', auth_style: 'fields' }

    await withCli(
      t,
      async (cli) => {
        expect(await cli(['connectors:connect', 'snowflake', '--json'], true)).toMatchObject({
          user_next_steps: 'Open the URL. In the dialog that opens there, enter your Snowflake credentials.',
        })
      },
      { mockRoutes: [...baseRoutes, { path: CONNECTIONS_PATH, response: { connections: [snowflake] } }] },
    )
  })

  test('connectors:connect --json hands an agent the page and a check command', async (t) => {
    await withCli(t, async (cli) => {
      expect(await cli(['connectors:connect', 'resend', '--surface', 'agent', '--json'], true)).toMatchObject({
        service: 'resend',
        surface: 'agent',
        status: 'pending',
        url: pageUrl('resend', 'agent'),
        user_next_steps: 'Open the URL. In the dialog that opens there, paste your Resend API key.',
        check_command: 'netlify connectors:connect resend --surface agent --check',
      })
    })
  })

  test('connectors:connect names the project when its config only resolves offline', async (t) => {
    const missingBase = { ...siteInfo, build_settings: { base: 'not-in-this-folder' } }

    await withCli(
      t,
      async (cli) => {
        expect(await cli(['connectors:connect', 'resend', '--json'], true)).toMatchObject({
          url: pageUrl('resend', 'agent'),
        })
        expect(await cli(['connectors:list'])).toContain('Connectors of site-name')
      },
      {
        mockRoutes: [
          { path: 'sites/site_id', response: missingBase },
          ...routes.filter(({ path }) => path !== 'sites/site_id'),
        ],
      },
    )
  })

  test('connectors:connect connects agent runs when no surface is named', async (t) => {
    await withCli(t, async (cli) => {
      expect(await cli(['connectors:connect', 'resend', '--json'], true)).toMatchObject({
        surface: 'agent',
        url: pageUrl('resend', 'agent'),
      })
    })
  })

  test('connectors:connect leaves the live app alone unless it is named', async (t) => {
    const notion = {
      service: 'notion',
      name: 'Notion',
      ...mine,
      surfaces: [
        { name: 'agent', ...mine },
        { name: 'runtime', connected: false },
      ],
    }

    await withCli(
      t,
      async (cli) => {
        const output = (await cli(['connectors:connect', 'notion'])) as string

        expect(output).toContain('Notion to agent runs of site-name')
        expect(output).not.toContain('https://app.example.com')
      },
      { mockRoutes: [...baseRoutes, { path: CONNECTIONS_PATH, response: { connections: [notion] } }] },
    )
  })

  test('connectors:connect --check reports a connection that has not landed', async (t) => {
    await withCli(t, async (cli) => {
      expect(await cli(['connectors:connect', 'resend', '--surface', 'runtime', '--check', '--json'], true)).toEqual({
        service: 'resend',
        surface: 'runtime',
        status: 'pending',
      })
    })
  })

  test('connectors:connect leaves a connected service alone', async (t) => {
    await withCli(t, async (cli) => {
      const output = (await cli(['connectors:connect', 'Airtable', '--surface', 'runtime'])) as string

      expect(output).toContain('Airtable to the live app of site-name')
      expect(output).not.toContain('https://app.example.com')
    })
  })

  test('connectors:connect refuses a service the project does not offer', async (t) => {
    await withCli(t, async (cli) => {
      await expect(cli(['connectors:connect', 'nope', '--surface', 'agent'])).rejects.toThrow(
        'No connector named "nope" is available for site-name',
      )
    })
  })

  test('connectors:connect refuses the live app for a service only agent runs can use', async (t) => {
    await withCli(t, async (cli) => {
      await expect(cli(['connectors:connect', 'figma', '--surface', 'runtime'])).rejects.toThrow(
        "Figma can't be connected to the live app.",
      )
    })
  })

  test('connectors:disconnect revokes the live app’s connection', async (t) => {
    await withCli(t, async (cli, requests) => {
      const output = (await cli(['connectors:disconnect', 'airtable'])) as string

      expect(output).toContain('Airtable from the live app of site-name')
      expect(deleted(requests)).toEqual([`/api/v1/${CONNECTIONS_PATH}/airtable/runtime`])
    })
  })

  test('connectors:disconnect revokes the agent runs’ connection', async (t) => {
    await withCli(t, async (cli, requests) => {
      const output = (await cli(['connectors:disconnect', 'figma'])) as string

      expect(output).toContain('Figma from agent runs of site-name')
      expect(deleted(requests)).toEqual([`/api/v1/${CONNECTIONS_PATH}/figma`])
    })
  })

  test('connectors:disconnect asks which surface when both are connected', async (t) => {
    await withCli(t, async (cli, requests) => {
      await expect(cli(['connectors:disconnect', 'linear'])).rejects.toThrow(
        'Pass --surface agent or --surface runtime.',
      )
      expect(deleted(requests)).toEqual([])

      await cli(['connectors:disconnect', 'linear', '--surface', 'agent'])
      expect(deleted(requests)).toEqual([`/api/v1/${CONNECTIONS_PATH}/linear`])
    })
  })

  test('connectors:disconnect sends nothing for a service that is not connected', async (t) => {
    await withCli(t, async (cli, requests) => {
      const output = (await cli(['connectors:disconnect', 'airtable', '--surface', 'agent'])) as string

      expect(output).toContain('Airtable is not connected to agent runs of site-name')
      expect(deleted(requests)).toEqual([])
    })
  })

  test('connectors:disconnect says only owners can change a live app’s connectors', async (t) => {
    const forbidden: Route[] = [
      ...baseRoutes,
      { path: CONNECTIONS_PATH, response: { connections } },
      { path: `${CONNECTIONS_PATH}/:service/runtime`, method: 'DELETE', status: 403 },
    ]

    await withCli(
      t,
      async (cli) => {
        await expect(cli(['connectors:disconnect', 'airtable'])).rejects.toThrow(
          'Only team owners can change the connectors a live app uses.',
        )
      },
      { mockRoutes: forbidden },
    )
  })
})

describe('connectors outside a project', () => {
  test('connectors:list shows the user’s own connections', async (t) => {
    await withCli(
      t,
      async (cli) => {
        expect(await cli(['connectors:list', '--json'], true)).toEqual([
          {
            id: 'conn_1',
            service: 'figma',
            name: 'Figma',
            status: 'connected',
            account: 'me@example.com',
            connected_at: connectedAt,
            projects: ['site-name'],
            hidden_projects: 1,
          },
          {
            id: 'conn_2',
            service: 'github',
            name: 'GitHub',
            status: 'needs_reconnecting',
            account: 'work',
            connected_at: null,
            projects: [],
            hidden_projects: 0,
          },
          {
            id: 'conn_3',
            service: 'github',
            name: 'GitHub',
            status: 'connected',
            account: 'personal',
            connected_at: null,
            projects: [],
            hidden_projects: 0,
          },
        ])

        const output = (await cli(['connectors:list'])) as string
        expect(output).toContain('Your connectors')
        expect(output).toContain('site-name, 1 hidden')
      },
      { env: outsideProject },
    )
  })

  test('connectors:list --project lists that project’s connectors', async (t) => {
    await withCli(
      t,
      async (cli) => {
        expect(await cli(['connectors:list', '--project', 'site_id'])).toContain('Connectors of site-name')
      },
      { env: outsideProject },
    )
  })

  test('connectors:list --project names the project in the command it suggests', async (t) => {
    await withCli(
      t,
      async (cli) => {
        const output = (await cli(['connectors:list', '--project', 'site_id'])) as string

        expect(output).toContain('No connectors are connected to site-name.')
        expect(output).toContain('netlify connectors:connect <service> --project site_id')
      },
      { env: outsideProject, mockRoutes: [...baseRoutes, { path: CONNECTIONS_PATH, response: { connections: [] } }] },
    )
  })

  test('connectors:connect --project keeps the project in the check command', async (t) => {
    await withCli(
      t,
      async (cli) => {
        const args = ['connectors:connect', 'resend', '--surface', 'runtime', '--project', 'site_id']
        const checkCommand = 'netlify connectors:connect resend --surface runtime --check --project site_id'

        expect(await cli(args)).toContain(`After connecting, run: ${checkCommand}`)
        expect(await cli([...args, '--json'], true)).toMatchObject({ check_command: checkCommand })
      },
      { env: outsideProject },
    )
  })

  test('connectors:connect needs a project', async (t) => {
    await withCli(
      t,
      async (cli) => {
        await expect(cli(['connectors:connect', 'figma'])).rejects.toThrow('Connecting figma needs a project.')
      },
      { env: outsideProject },
    )
  })

  test('connectors:disconnect removes the user’s connection from every project', async (t) => {
    await withCli(
      t,
      async (cli, requests) => {
        const output = (await cli(['connectors:disconnect', 'figma'])) as string

        expect(output).toContain('Figma from every project')
        expect(deleted(requests)).toEqual(['/api/v1/user/connections/conn_1'])
      },
      { env: outsideProject },
    )
  })

  test('connectors:disconnect takes an ID when a service has several connections', async (t) => {
    await withCli(
      t,
      async (cli, requests) => {
        await expect(cli(['connectors:disconnect', 'github'])).rejects.toThrow('conn_3 (GitHub, personal)')
        expect(deleted(requests)).toEqual([])

        await cli(['connectors:disconnect', 'conn_3'])
        expect(deleted(requests)).toEqual(['/api/v1/user/connections/conn_3'])
      },
      { env: outsideProject },
    )
  })

  test('connectors:disconnect refuses a service the user has not connected', async (t) => {
    await withCli(
      t,
      async (cli) => {
        await expect(cli(['connectors:disconnect', 'nope'])).rejects.toThrow('You have no connection to "nope".')
      },
      { env: outsideProject },
    )
  })
})

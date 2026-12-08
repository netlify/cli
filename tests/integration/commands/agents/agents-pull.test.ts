import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import execa from 'execa'
import { describe, expect, test } from 'vitest'

import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, withMockApi } from '../../utils/mock-api.js'
import { withSiteBuilder } from '../../utils/site-builder.js'
import { mockAgentRunner, mockSessionDone, mockSessionListEntry, mockSiteInfo } from './fixtures.js'

const gitEnv = {
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

const git = async (cwd: string, args: string[]) => (await execa('git', args, { cwd, env: gitEnv })).stdout.trim()

const setUpRepo = async (directory: string) => {
  await git(directory, ['init', '--quiet', '--initial-branch', 'main'])
  await writeFile(join(directory, '.gitignore'), '.netlify\n')
  await writeFile(join(directory, 'index.html'), '<h1>Home</h1>\n')
  await git(directory, ['add', '--all'])
  await git(directory, ['commit', '--quiet', '--message', 'Initial commit'])
  const base = await git(directory, ['rev-parse', 'HEAD'])

  await writeFile(join(directory, 'index.html'), '<h1>Home</h1>\n<a href="/contact">Contact</a>\n')
  await writeFile(join(directory, 'contact.html'), '<h1>Contact</h1>\n')
  await git(directory, ['add', '--all'])
  const diff = `${await git(directory, ['diff', '--cached', base])}\n`
  await git(directory, ['reset', '--quiet', '--hard', base])
  await git(directory, ['clean', '--quiet', '--force'])
  return { base, diff }
}

const routesFor = (
  runner: typeof mockAgentRunner & { sha?: string },
  diff: string,
  sessions: object[] = [mockSessionDone],
) => [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: runner },
  { path: 'agent_runners/agent_runner_id/sessions', response: sessions.map(mockSessionListEntry) },
  {
    path: 'agent_runners/agent_runner_id/diff',
    response: (_req: unknown, res: { type: (type: string) => { send: (body: string) => void } }) => {
      res.type('text/plain').send(diff)
    },
  },
]

describe('agents:pull command', () => {
  test('commits the run onto a branch from its base commit', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'index.html'), '<h1>Home</h1>\n<p>Local change</p>\n')
      await git(builder.directory, ['commit', '--quiet', '--all', '--message', 'Local work'])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl }) => {
        const result = (await callCli(
          ['agents:pull', 'agent_runner_id', '--json'],
          getCLIOptions({ apiUrl, builder, env: gitEnv }),
          true,
        )) as Record<string, unknown>

        expect(result).toMatchObject({
          branch: 'agents/agent_runner_id',
          base_sha: base,
          base_found: true,
          committed: true,
          files_changed: ['contact.html', 'index.html'],
        })
        expect(await git(builder.directory, ['rev-parse', 'HEAD~1'])).toBe(base)
        expect(await git(builder.directory, ['log', '-1', '--format=%B'])).toContain('Agent-Run: agent_runner_id')
        expect(await git(builder.directory, ['status', '--porcelain'])).toBe('')
      })
    })
  })

  test('leaves the repository untouched when the changes conflict', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'index.html'), '<h1>Welcome</h1>\n')
      await git(builder.directory, ['commit', '--quiet', '--all', '--message', 'Rewrite home'])
      const head = await git(builder.directory, ['rev-parse', 'HEAD'])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: 'f'.repeat(40) }, diff), async ({ apiUrl }) => {
        const error = (await callCli(
          ['agents:pull', 'agent_runner_id'],
          getCLIOptions({ apiUrl, builder, env: gitEnv }),
        ).catch((error_: unknown) => error_)) as { exitCode: number; stderr: string }

        expect(error.exitCode).toBe(1)
        expect(error.stderr).toContain('Conflicting files: index.html')
        expect(error.stderr).toContain('--exclude index.html')
        expect(await git(builder.directory, ['rev-parse', 'HEAD'])).toBe(head)
        expect(await git(builder.directory, ['branch', '--show-current'])).toBe('main')
        expect(await git(builder.directory, ['branch', '--list', 'agents/*'])).toBe('')
        expect(await git(builder.directory, ['status', '--porcelain'])).toBe('')
      })
    })
  })

  test('refuses to run with uncommitted changes', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'index.html'), '<h1>Unsaved</h1>\n')

      await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl }) => {
        await expect(
          callCli(['agents:pull', 'agent_runner_id'], getCLIOptions({ apiUrl, builder, env: gitEnv })),
        ).rejects.toThrow('Your working tree has uncommitted changes')
      })
    })
  })

  const pull = (
    args: string[],
    apiUrl: string,
    builder: Parameters<typeof getCLIOptions>[0]['builder'],
    env: Record<string, string> = gitEnv,
  ) => callCli(['agents:pull', 'agent_runner_id', ...args], getCLIOptions({ apiUrl, builder, env }))

  const failure = (promise: Promise<unknown>) =>
    promise.catch((error_: unknown) => error_) as Promise<{ exitCode: number; stdout: string; stderr: string }>

  test('--no-commit leaves the changes staged on a custom branch', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)

      await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl }) => {
        const result = JSON.parse(
          (await pull(['--no-commit', '--branch', 'try-agent', '--json'], apiUrl, builder)) as string,
        ) as Record<string, unknown>

        expect(result).toMatchObject({
          branch: 'try-agent',
          committed: false,
          files_changed: ['contact.html', 'index.html'],
        })
        expect(await git(builder.directory, ['rev-parse', 'HEAD'])).toBe(base)
        expect(await git(builder.directory, ['diff', '--cached', '--name-only'])).toBe('contact.html\nindex.html')
      })
    })
  })

  test('--session pulls the code as it was after that session, from the commit the session started on', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'about.html'), '<h1>About</h1>\n')
      await git(builder.directory, ['add', '--all'])
      await git(builder.directory, ['commit', '--quiet', '--message', 'Synced later'])
      const synced = await git(builder.directory, ['rev-parse', 'HEAD'])
      const session = { ...mockSessionDone, base_sha: base }
      const later = {
        ...mockSessionDone,
        id: 'session_later',
        created_at: '2024-01-15T11:00:00.000Z',
        prompt: 'Add a footer',
      }
      const routes = [
        ...routesFor({ ...mockAgentRunner, sha: synced }, 'unused', [session, later]),
        {
          path: 'agent_runners/agent_runner_id/sessions/:session/diff/cumulative',
          response: (_req: unknown, res: { type: (type: string) => { send: (body: string) => void } }) => {
            res.type('text/plain').send(diff)
          },
        },
      ]

      await withMockApi(routes, async ({ apiUrl, requests }) => {
        const result = JSON.parse((await pull(['--session', 'session_done', '--json'], apiUrl, builder)) as string) as {
          base_sha: string
          files_changed: string[]
        }

        expect(result.base_sha).toBe(base)
        expect(result.files_changed).toEqual(['contact.html', 'index.html'])
        expect(requests.some((request) => request.path.endsWith('/sessions/session_done/diff/cumulative'))).toBe(true)
        expect(requests.some((request) => request.path.endsWith('/agent_runners/agent_runner_id/diff'))).toBe(false)

        await git(builder.directory, ['switch', '--quiet', 'main'])
        await git(builder.directory, ['branch', '--quiet', '-D', 'agents/agent_runner_id'])
        const error = await failure(pull(['--session', 'session_other'], apiUrl, builder))
        expect(error.stderr).toContain('Session session_other is not part of agent run agent_runner_id')
      })
    })
  })

  test('--exclude skips conflicting files', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'index.html'), '<h1>Welcome</h1>\n')
      await git(builder.directory, ['commit', '--quiet', '--all', '--message', 'Rewrite home'])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: 'f'.repeat(40) }, diff), async ({ apiUrl }) => {
        const result = JSON.parse((await pull(['--exclude', 'index.html', '--json'], apiUrl, builder)) as string) as {
          files_changed: string[]
        }

        expect(result.files_changed).toEqual(['contact.html'])
        expect(await readFile(join(builder.directory, 'index.html'), 'utf8')).toBe('<h1>Welcome</h1>\n')
      })
    })
  })

  test('fails outside a git repository and when the branch exists', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()

      await withMockApi(routesFor(mockAgentRunner, ''), async ({ apiUrl }) => {
        expect((await failure(pull([], apiUrl, builder))).stderr).toContain('agents:pull needs a git repository')

        const { base, diff } = await setUpRepo(builder.directory)
        await git(builder.directory, ['branch', 'agents/agent_runner_id'])
        await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl: secondApiUrl }) => {
          expect((await failure(pull([], secondApiUrl, builder))).stderr).toContain(
            'Branch agents/agent_runner_id already exists',
          )
        })
      })
    })
  })

  test('keeps the changes staged when git cannot commit', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)
      await git(builder.directory, ['config', 'user.useConfigOnly', 'true'])
      const noIdentity = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', EMAIL: '' }

      await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl }) => {
        const output = (await pull([], apiUrl, builder, noIdentity)) as string

        expect(output).toContain('could not be committed')
        expect(await git(builder.directory, ['branch', '--show-current'])).toBe('agents/agent_runner_id')
        expect(await git(builder.directory, ['diff', '--cached', '--name-only'])).toBe('contact.html\nindex.html')
      })
    })
  })

  test('returns to a detached HEAD after a conflict', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'index.html'), '<h1>Welcome</h1>\n')
      await git(builder.directory, ['commit', '--quiet', '--all', '--message', 'Rewrite home'])
      await git(builder.directory, ['switch', '--quiet', '--detach'])
      const head = await git(builder.directory, ['rev-parse', 'HEAD'])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: 'f'.repeat(40) }, diff), async ({ apiUrl }) => {
        expect((await failure(pull([], apiUrl, builder))).exitCode).toBe(1)
        expect(await git(builder.directory, ['rev-parse', 'HEAD'])).toBe(head)
        expect(await git(builder.directory, ['branch', '--show-current'])).toBe('')
        expect(await git(builder.directory, ['branch', '--list', 'agents/*'])).toBe('')
      })
    })
  })

  test('fetches a base commit that only the remote has', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      const origin = join(builder.directory, '..', 'origin.git')
      await execa('git', ['init', '--quiet', '--bare', origin])
      await git(builder.directory, ['remote', 'add', 'origin', origin])
      await git(builder.directory, ['switch', '--quiet', '--create', 'remote-only'])
      await writeFile(join(builder.directory, 'about.html'), '<h1>About</h1>\n')
      await git(builder.directory, ['add', 'about.html'])
      await git(builder.directory, ['commit', '--quiet', '--message', 'Add about page'])
      const remoteOnly = await git(builder.directory, ['rev-parse', 'HEAD'])
      await git(builder.directory, ['push', '--quiet', 'origin', 'remote-only'])
      await git(builder.directory, ['switch', '--quiet', 'main'])
      await git(builder.directory, ['branch', '--quiet', '-D', 'remote-only'])
      await git(builder.directory, ['update-ref', '-d', 'refs/remotes/origin/remote-only'])
      await git(builder.directory, ['reflog', 'expire', '--expire=now', '--all'])
      await git(builder.directory, ['gc', '--quiet', '--prune=now'])
      await expect(git(builder.directory, ['cat-file', '-e', `${remoteOnly}^{commit}`])).rejects.toThrow()

      await withMockApi(routesFor({ ...mockAgentRunner, sha: remoteOnly }, diff), async ({ apiUrl }) => {
        const result = JSON.parse((await pull(['--json'], apiUrl, builder)) as string) as Record<string, unknown>

        expect(result).toMatchObject({ base_sha: remoteOnly, base_found: true, committed: true })
        expect(await git(builder.directory, ['rev-parse', 'HEAD~1'])).toBe(remoteOnly)
      })
    })
  })

  test('applies on top of HEAD when the base commit is unknown', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      const head = await git(builder.directory, ['rev-parse', 'HEAD'])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: 'f'.repeat(40) }, diff), async ({ apiUrl }) => {
        const output = (await pull([], apiUrl, builder)) as string

        expect(output).toContain('(ffffffffffff) is not in this repository, so the changes were applied on top of main')
        expect(await git(builder.directory, ['rev-parse', 'HEAD~1'])).toBe(head)
      })
    })
  })

  test('refuses to overwrite an ignored local file that the base commit tracks', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { diff } = await setUpRepo(builder.directory)
      await writeFile(join(builder.directory, 'local.env'), 'TOKEN=example\n')
      await git(builder.directory, ['add', 'local.env'])
      await git(builder.directory, ['commit', '--quiet', '--message', 'Track env file'])
      const tracksEnv = await git(builder.directory, ['rev-parse', 'HEAD'])
      await writeFile(join(builder.directory, '.gitignore'), '.netlify\nlocal.env\n')
      await git(builder.directory, ['rm', '--quiet', '--cached', 'local.env'])
      await git(builder.directory, ['commit', '--quiet', '--all', '--message', 'Stop tracking env file'])
      await writeFile(join(builder.directory, 'local.env'), 'TOKEN=local-secret\n')

      await withMockApi(routesFor({ ...mockAgentRunner, sha: tracksEnv }, diff), async ({ apiUrl }) => {
        const error = await failure(pull([], apiUrl, builder))

        expect(error.stderr).toContain('tracks files you have locally but are not in git: local.env')
        expect(await readFile(join(builder.directory, 'local.env'), 'utf8')).toBe('TOKEN=local-secret\n')
        expect(await git(builder.directory, ['branch', '--show-current'])).toBe('main')
        expect(await git(builder.directory, ['branch', '--list', 'agents/*'])).toBe('')
      })
    })
  })

  test('ignores git variables that point at another repository', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await builder.build()
      const { base, diff } = await setUpRepo(builder.directory)
      const other = join(builder.directory, '..', 'other-repo')
      await execa('git', ['init', '--quiet', other])

      await withMockApi(routesFor({ ...mockAgentRunner, sha: base }, diff), async ({ apiUrl }) => {
        await pull([], apiUrl, builder, { ...gitEnv, GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other })

        expect(await git(builder.directory, ['branch', '--show-current'])).toBe('agents/agent_runner_id')
        await expect(
          execa('git', ['rev-parse', '--verify', 'agents/agent_runner_id'], { cwd: other }),
        ).rejects.toThrow()
      })
    })
  })
})

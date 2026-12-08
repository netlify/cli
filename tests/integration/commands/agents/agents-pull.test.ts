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

const routesFor = (runner: typeof mockAgentRunner & { sha?: string }, diff: string) => [
  { path: 'sites/site_id', response: mockSiteInfo },
  { path: 'sites/site_id/service-instances', response: [] },
  { path: 'user', response: { name: 'test user' } },
  { path: 'accounts', response: [{ slug: 'test-account' }] },
  { path: 'agent_runners/agent_runner_id', response: runner },
  { path: 'agent_runners/agent_runner_id/sessions', response: [mockSessionListEntry(mockSessionDone)] },
  {
    path: 'agent_runners/agent_runner_id/diff',
    response: (_req: unknown, res: { type: (type: string) => { send: (body: string) => void } }) => {
      res.type('text/plain').send(diff)
    },
  },
]

describe('agents:pull command', () => {
  test('commits the run onto a branch from its base commit and writes the history', async (t) => {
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
          handoff_path: '.netlify/agent-runs/agent_runner_id.md',
        })
        expect(await git(builder.directory, ['rev-parse', 'HEAD~1'])).toBe(base)
        expect(await git(builder.directory, ['log', '-1', '--format=%B'])).toContain('Agent-Run: agent_runner_id')
        expect(await git(builder.directory, ['status', '--porcelain'])).toBe('')

        const handoff = await readFile(join(builder.directory, '.netlify/agent-runs/agent_runner_id.md'), 'utf8')
        expect(handoff).toContain('### Request\n\nAdd a contact page')
        expect(handoff).toContain('A: No (Name, email and message only)')
        expect(handoff).toContain('A: (skipped, with the instruction: Use Netlify Forms)')
        expect(handoff).toContain('Added a contact page at /contact.')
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
})

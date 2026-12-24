import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import type express from 'express'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'

import { git, initPushedRepository, isolateGitConfig, writeFiles } from '../../../utils/git.js'

import { callCli } from '../../utils/call-cli.js'
import { getCLIOptions, type MockApi, type Route } from '../../utils/mock-api.js'
import { withSiteBuilder, type SiteBuilder } from '../../utils/site-builder.js'
import { normalize } from '../../utils/snapshots.js'
import { startDeployMockApi } from './deploy-api-routes.js'

const NETLIFY_GIT_URL = 'https://git.netlify.com/test-account/test-site.git'

const siteInfo = {
  id: 'site_id',
  name: 'test-site',
  account_slug: 'test-account',
  admin_url: 'https://app.netlify.com/projects/test-site',
  ssl_url: 'https://test-site.netlify.app',
  url: 'https://test-site.netlify.app',
  build_settings: {
    provider: 'netlify-git',
    repo_url: 'https://hgit.services-prod.nsvcs.net/abc123',
    repo_branch: 'main',
  },
}

const readyDeploy = {
  id: 'deploy_id',
  site_id: 'site_id',
  name: 'test-site',
  state: 'ready',
  deploy_ssl_url: 'https://deploy-id--test-site.netlify.app',
  admin_url: 'https://app.netlify.com/projects/test-site',
  ssl_url: 'https://test-site.netlify.app',
}

interface RemoteDeployOutput {
  deploy_id: string
  deploy_url: string
  commit_sha: string
  url?: string
}

interface Harness {
  mockApi: MockApi
  logServer?: WebSocketServer
  buildRequests: Record<string, unknown>[]
  /** Bodies of the requests that set up Netlify Git for a project with no repository. */
  linkRequests: unknown[]
  /** A local bare repository standing in for the project's Netlify Git repository. */
  netlifyGit: string
}

const startFakeDeployLog = async (lines: string[], onSent: () => void) => {
  const server = new WebSocketServer({ port: 0 })
  await once(server, 'listening')
  server.on('connection', (ws) => {
    ws.once('message', () => {
      for (const line of lines) {
        ws.send(JSON.stringify({ message: line }))
      }
      onSent()
    })
  })
  vi.stubEnv('NETLIFY_SOCKETEER_URL', `ws://localhost:${String((server.address() as AddressInfo).port)}`)
  return server
}

/**
 * With `buildLog`, the deploy stays building until those lines have been streamed. With `failWith`, the
 * deploy fails with that error. With `rejectBuildWith`, the API refuses to start the build. With `stuck`,
 * the deploy never finishes.
 */
const setUp = async (
  builder: SiteBuilder,
  site: Record<string, unknown> = siteInfo,
  {
    buildLog,
    failWith,
    rejectBuildWith,
    stuck,
  }: {
    buildLog?: string[]
    failWith?: string
    rejectBuildWith?: string
    stuck?: boolean
  } = {},
): Promise<Harness> => {
  const root = join(builder.directory, '..')
  await isolateGitConfig(root)
  const netlifyGit = join(root, 'netlify-git.git')
  await git(root, 'init', '--bare', '--quiet', netlifyGit)
  await git(root, 'config', '--file', join(root, 'gitconfig'), `url.${netlifyGit}.insteadOf`, NETLIFY_GIT_URL)
  // Keeps the snapshot object store, which lives in the user's cache directory, out of the real one.
  for (const name of ['HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA']) {
    vi.stubEnv(name, join(root, 'home'))
  }
  // Keeps the CLI off the real log stream; `startFakeDeployLog` points it at a local one instead.
  vi.stubEnv('NETLIFY_SOCKETEER_URL', 'ws://127.0.0.1:9')
  let deployState = failWith ? 'error' : buildLog || stuck ? 'building' : 'ready'
  const logServer =
    buildLog &&
    (await startFakeDeployLog(buildLog, () => {
      deployState = 'ready'
    }))

  const buildRequests: Record<string, unknown>[] = []
  const linkRequests: unknown[] = []
  const routes: Route[] = [
    { path: 'sites/site_id', response: site },
    {
      path: 'sites/site_id',
      method: 'PATCH',
      response: (req: express.Request, res: express.Response) => {
        linkRequests.push(req.body)
        res.json({ ...site, build_settings: siteInfo.build_settings })
      },
    },
    { path: 'sites', method: 'GET', response: [site] },
    { path: 'accounts', response: [{ slug: 'test-account' }] },
    { path: 'accounts/test-account/env', response: [] },
    {
      path: 'sites/site_id/builds',
      method: 'POST',
      response: (req: express.Request, res: express.Response) => {
        buildRequests.push({ ...(req.query as Record<string, unknown>), ...(req.body as Record<string, unknown>) })
        if (rejectBuildWith) {
          res.status(403).json({ message: rejectBuildWith })
          return
        }
        res.json({ id: 'build_id', deploy_id: 'deploy_id' })
      },
    },
    {
      path: 'sites/site_id/builds',
      method: 'GET',
      // Stands in for the Netlify Git webhook: every pushed commit has a build.
      response: (_req: express.Request, res: express.Response) => {
        void git(netlifyGit, 'for-each-ref', '--format=%(objectname)').then((shas) => {
          const builds = [...new Set(shas.split('\n').filter(Boolean))].map((sha) => ({
            id: `build_${sha}`,
            deploy_id: 'deploy_id',
            sha,
          }))
          res.json(builds)
        })
      },
    },
    {
      path: 'sites/site_id/deploys/deploy_id',
      method: 'GET',
      response: (_req: express.Request, res: express.Response) => {
        res.json({ ...readyDeploy, state: deployState, error_message: failWith })
      },
    },
  ]
  const mockApi = await startDeployMockApi({ routes })

  return { mockApi, logServer, buildRequests, linkRequests, netlifyGit }
}

const setUpForgeProject = async (
  builder: SiteBuilder,
  options?: Parameters<typeof setUp>[2],
  {
    build_settings: buildSettings,
    ...siteOverrides
  }: { build_settings?: Record<string, unknown>; [key: string]: unknown } = {},
) => {
  const forge = join(builder.directory, '..', 'forge.git')
  await git(builder.directory, 'init', '--bare', '--quiet', forge)
  const site = {
    ...siteInfo,
    build_settings: { provider: 'github', repo_url: forge, repo_branch: 'main', ...buildSettings },
    ...siteOverrides,
  }
  const harness = await setUp(builder, site, options)
  await initPushedRepository(builder.directory, forge)
  return { harness, forge, head: await git(builder.directory, 'rev-parse', 'HEAD') }
}

const hashFile = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')

/** What a deploy must never change: the user's repository. */
const snapshotClone = async (dir: string) => ({
  head: await git(dir, 'rev-parse', 'HEAD'),
  status: await git(dir, 'status', '--porcelain'),
  index: await hashFile(join(dir, '.git', 'index')),
  config: await hashFile(join(dir, '.git', 'config')),
  refs: await git(dir, 'for-each-ref'),
})

const listNetlifyRefs = (repo: string) => git(repo, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/netlify')

const deployRemote = async (builder: SiteBuilder, harness: Harness, args: string[] = []): Promise<string> =>
  (await callCli(['deploy', '--remote', ...args], getCLIOptions({ apiUrl: harness.mockApi.apiUrl, builder }))) as string

const deployRemoteJson = async (builder: SiteBuilder, harness: Harness, args: string[] = []) =>
  JSON.parse(await deployRemote(builder, harness, ['--json', ...args])) as RemoteDeployOutput

describe('deploy --remote', () => {
  let harness: Harness | undefined

  beforeEach(() => {
    harness = undefined
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await harness?.mockApi.close()
    harness?.logServer?.close()
  })

  test('deploys a draft by pushing a snapshot to a draft ref and following the resulting build', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder
        .withContentFile({ path: 'index.html', content: '<h1>Draft</h1>' })
        .withContentFile({ path: '.gitignore', content: 'dist/\n' })
        .withContentFile({ path: 'dist/index.html', content: 'built' })
      await builder.build()
      harness = await setUp(builder)

      const output = await deployRemoteJson(builder, harness, ['--message', 'Trying a thing'])

      expect(output).toMatchObject({ deploy_id: 'deploy_id', deploy_url: readyDeploy.deploy_ssl_url })
      expect(output.url).toBeUndefined()
      expect(await git(harness.netlifyGit, 'for-each-ref', '--format=%(objectname) %(refname)')).toMatch(
        new RegExp(`^${output.commit_sha} refs/netlify/drafts/[0-9a-f]{16}$`),
      )
      expect(await git(harness.netlifyGit, 'ls-tree', '-r', '--name-only', output.commit_sha)).toBe(
        '.gitignore\nindex.html',
      )
      expect(await git(harness.netlifyGit, 'log', '-1', '--format=%s', output.commit_sha)).toBe('Trying a thing')
      expect(harness.buildRequests).toEqual([])
    })
  })

  test('deploys to production by pushing to the production branch and following the resulting build', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Live</h1>' })
      await builder.build()
      harness = await setUp(builder)

      const output = await deployRemoteJson(builder, harness, ['--prod'])

      expect(output).toMatchObject({ deploy_id: 'deploy_id', url: readyDeploy.ssl_url })
      expect(await git(harness.netlifyGit, 'rev-parse', 'refs/heads/main')).toBe(output.commit_sha)
      expect(harness.buildRequests).toEqual([])
    })
  })

  test('checks the production lock before pushing to the production branch', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Live</h1>' })
      await builder.build()
      harness = await setUp(builder, { ...siteInfo, published_deploy: { id: 'published', locked: true } })

      await expect(deployRemoteJson(builder, harness, ['--prod'])).rejects.toThrow(/Deployments are "locked"/)
      expect(await git(harness.netlifyGit, 'for-each-ref')).toBe('')
    })
  })

  test.skipIf(process.platform === 'win32')(
    "never runs git config or hooks planted in the project's .netlify/git",
    async (t) => {
      await withSiteBuilder(t, async (builder) => {
        builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
        await builder.build()
        harness = await setUp(builder)
        const marker = join(builder.directory, '..', 'pwned')
        await writeFiles(builder.directory, {
          '.netlify/git/HEAD': 'ref: refs/heads/main\n',
          '.netlify/git/config': `[core]\n\tbare = true\n\tfsmonitor = "touch ${marker}"\n`,
          '.netlify/git/hooks/pre-push': `#!/bin/sh\ntouch ${marker}\n`,
        })
        await chmod(join(builder.directory, '.netlify/git/hooks/pre-push'), 0o755)

        await deployRemoteJson(builder, harness)

        expect(existsSync(marker)).toBe(false)
      })
    },
  )

  test('builds the pushed commit of a project on a third-party git host', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness

      const output = await deployRemoteJson(builder, harness)

      expect(output.commit_sha).toBe(project.head)
      expect(harness.buildRequests).toEqual([
        { commit_sha: project.head, branch: 'main', draft: true, deploy_source: 'cli' },
      ])
    })
  })

  test('streams the build log, then prints the draft URL and how to deploy it to production', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, {
        buildLog: ['Installing dependencies', 'Build script success'],
      })
      harness = project.harness

      expect(normalize(await deployRemote(builder, harness))).toMatchSnapshot()
    })
  })

  test('prints the production URL when deploying to production', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness

      expect(normalize(await deployRemote(builder, harness, ['--prod']))).toMatchSnapshot()
    })
  })

  test('deploys an already-pushed commit from any branch to production without pushing', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness
      await git(builder.directory, 'switch', '--quiet', '--create', 'feature')
      await git(builder.directory, 'commit', '--quiet', '--allow-empty', '--message', 'Feature')
      await git(builder.directory, 'push', '--quiet', '--set-upstream', 'origin', 'feature')
      const head = await git(builder.directory, 'rev-parse', 'HEAD')
      const forgeRefs = await git(project.forge, 'for-each-ref')

      const output = await deployRemoteJson(builder, harness, ['--prod'])

      expect(output.commit_sha).toBe(head)
      expect(harness.buildRequests).toEqual([{ commit_sha: head, branch: 'main', draft: false, deploy_source: 'cli' }])
      expect(await git(project.forge, 'for-each-ref')).toBe(forgeRefs)
    })
  })

  test('deploys uncommitted changes on a third-party git host by pushing them to a hidden draft ref there', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness
      await writeFiles(builder.directory, { 'index.html': '<h1>Uncommitted</h1>', 'new.html': 'new' })
      const before = await snapshotClone(builder.directory)

      const output = await deployRemoteJson(builder, harness, ['--message', 'Trying a thing'])

      expect(output).toMatchObject({ deploy_id: 'deploy_id', deploy_url: readyDeploy.deploy_ssl_url })
      expect(harness.buildRequests).toEqual([
        { commit_sha: output.commit_sha, branch: 'main', draft: true, title: 'Trying a thing', deploy_source: 'cli' },
      ])
      expect(await listNetlifyRefs(project.forge)).toMatch(
        new RegExp(`^${output.commit_sha} refs/netlify/drafts/[0-9a-f]{16}$`),
      )
      expect(await git(project.forge, 'rev-parse', `${output.commit_sha}^`)).toBe(project.head)
      expect(await git(project.forge, 'show', `${output.commit_sha}:index.html`)).toBe('<h1>Uncommitted</h1>')
      expect(await git(project.forge, 'show', `${output.commit_sha}:new.html`)).toBe('new')
      expect(await git(project.forge, 'rev-parse', 'refs/heads/main')).toBe(project.head)
      expect(await snapshotClone(builder.directory)).toEqual(before)
    })
  })

  test('deploys an unpushed commit to production through a hidden production ref, including untracked files', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness
      await writeFile(join(builder.directory, 'index.html'), '<h1>Live</h1>')
      await git(builder.directory, 'commit', '--quiet', '--all', '--message', 'Unpushed')
      await writeFile(join(builder.directory, 'scratch.txt'), 'notes')
      const head = await git(builder.directory, 'rev-parse', 'HEAD')

      const output = await deployRemote(builder, harness, ['--prod'])

      expect(output).toContain('1 untracked file')
      expect(output).not.toContain("won't be in this deploy")
      const [sha, ref] = (await listNetlifyRefs(project.forge)).split(' ')
      expect(ref).toMatch(/^refs\/netlify\/production\/[0-9a-f]{16}$/)
      expect(await git(project.forge, 'rev-parse', `${sha}^`)).toBe(head)
      expect(await git(project.forge, 'show', `${sha}:scratch.txt`)).toBe('notes')
      expect(harness.buildRequests).toEqual([{ commit_sha: sha, branch: 'main', draft: false, deploy_source: 'cli' }])
      expect(await git(project.forge, 'rev-parse', 'refs/heads/main')).toBe(project.head)
    })
  })

  test('checks the source, then the production lock, before pushing to a hidden production ref', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, {}, { published_deploy: { id: 'published', locked: true } })
      harness = project.harness
      await writeFile(join(builder.directory, 'index.html'), '<h1>Uncommitted</h1>')
      await git(builder.directory, 'remote', 'remove', 'origin')

      await expect(deployRemoteJson(builder, harness, ['--prod'])).rejects.toThrow(/has no remote for/)

      await git(builder.directory, 'remote', 'add', 'origin', project.forge)

      await expect(deployRemoteJson(builder, harness, ['--prod'])).rejects.toThrow(/Deployments are "locked"/)
      expect(await listNetlifyRefs(project.forge)).toBe('')
      expect(harness.buildRequests).toEqual([])
    })
  })

  test('refuses to push to a public repository without confirmation', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, {}, { build_settings: { public_repo: true } })
      harness = project.harness
      await writeFile(join(builder.directory, 'index.html'), '<h1>Uncommitted</h1>')

      await expect(deployRemoteJson(builder, harness)).rejects.toThrow(
        `Your repository ${project.forge} is public. Deploying your uncommitted changes or unpushed commits pushes them to it, where anyone can read them. Pass --yes or run this command in an interactive terminal to confirm`,
      )
      expect(await listNetlifyRefs(project.forge)).toBe('')
      expect(harness.buildRequests).toEqual([])
    })
  })

  test('pushes to a public repository without a prompt when passed --yes', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Committed</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, {}, { build_settings: { public_repo: true } })
      harness = project.harness
      await writeFile(join(builder.directory, 'index.html'), '<h1>Uncommitted</h1>')

      const output = await deployRemoteJson(builder, harness, ['--yes'])

      expect(await listNetlifyRefs(project.forge)).toMatch(new RegExp(`^${output.commit_sha} refs/netlify/drafts/`))
      expect(harness.buildRequests).toHaveLength(1)
    })
  })

  test('deploys untracked files next to a pushed commit, counting them in the change summary', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder)
      harness = project.harness
      await writeFiles(builder.directory, { 'scratch.txt': 'notes', 'notes.txt': 'more' })

      const output = await deployRemote(builder, harness)

      expect(output).toMatch(/2 files changed, 2 insertions\(\+\), 2 untracked files/)
      const [sha] = (await listNetlifyRefs(project.forge)).split(' ')
      expect(await git(project.forge, 'rev-parse', `${sha}^`)).toBe(project.head)
      expect(await git(project.forge, 'show', `${sha}:scratch.txt`)).toBe('notes')
      expect(harness.buildRequests).toEqual([{ commit_sha: sha, branch: 'main', draft: true, deploy_source: 'cli' }])
    })
  })

  test('fails with the deploy error and a link to the deploy logs when the deploy fails', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, { failWith: 'Build script returned non-zero exit code: 2' })
      harness = project.harness

      await expect(deployRemoteJson(builder, harness)).rejects.toThrow(
        /Deploy failed: Build script returned non-zero exit code: 2\s+Deploy logs: https:\/\/app\.netlify\.com\/projects\/test-site\/deploys\/deploy_id/,
      )
    })
  })

  test('says how to wait longer when the deploy times out', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, { stuck: true })
      harness = project.harness

      await expect(deployRemoteJson(builder, harness, ['--timeout', '2'])).rejects.toThrow(
        /Timed out after 2 seconds waiting for the deploy to finish\. .*pass a larger --timeout/,
      )
    })
  })

  test("fails with the API's reason when it refuses to start the build", async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      const project = await setUpForgeProject(builder, {
        rejectBuildWith: 'Builds for this site are currently stopped',
      })
      harness = project.harness

      await expect(deployRemoteJson(builder, harness)).rejects.toThrow(
        `Couldn't start a build of ${project.head}: Builds for this site are currently stopped`,
      )
    })
  })

  test('fails without creating a project when no project is linked', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      harness = await setUp(builder)

      await expect(
        callCli(
          ['deploy', '--remote'],
          getCLIOptions({ apiUrl: harness.mockApi.apiUrl, builder, env: { NETLIFY_SITE_ID: '' } }),
        ),
      ).rejects.toThrow(/--remote needs an existing Netlify project/)
      expect(
        harness.mockApi.requests.filter(({ method, path }) => method === 'POST' && path.endsWith('/sites')),
      ).toEqual([])
    })
  })

  test('sets up Netlify Git for a project with no repository, then deploys a snapshot of the directory', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      builder.withContentFile({ path: 'index.html', content: '<h1>Hi</h1>' })
      await builder.build()
      harness = await setUp(builder, { ...siteInfo, build_settings: { repo_url: '' } })

      const output = await deployRemoteJson(builder, harness)

      expect(harness.linkRequests).toEqual([{ repo: { provider: 'netlify-git' } }])
      expect(output.deploy_id).toBe('deploy_id')
      const [ref] = (await git(harness.netlifyGit, 'for-each-ref', '--format=%(refname)')).split('\n')
      expect(ref).toMatch(/^refs\/netlify\/drafts\//)
    })
  })

  test.each([['--dir', 'public'], ['--no-build'], ['--alias', 'preview'], ['--trigger']])(
    'rejects %s, which only applies to local builds',
    async (...flags) => {
      await expect(callCli(['deploy', '--remote', ...flags])).rejects.toThrow(/cannot be used with option/)
    },
  )
})

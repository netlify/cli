import { createHash } from 'node:crypto'
import { chmod, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  prepareSourceCommit,
  RemoteBuildError,
  resolveRemoteSource,
  type PrepareOptions,
  type RemoteSource,
} from '../../../../../src/commands/deploy/remote/source.js'
import type { SiteInfo } from '../../../../../src/utils/types.js'
import { createGitSandbox, git, listTree, writeFiles, type GitSandbox } from '../../../../utils/git.js'

let sandbox: GitSandbox | undefined

const setup = async () => {
  sandbox = await createGitSandbox()
  return sandbox
}

afterEach(async () => {
  await sandbox?.cleanup()
  sandbox = undefined
})

const getSiteInfo = (buildSettings: Partial<NonNullable<SiteInfo['build_settings']>> | undefined) =>
  ({ name: 'my-site', account_slug: 'my-team', build_settings: buildSettings }) as SiteInfo

const netlifyGitSettings = {
  provider: 'netlify-git',
  repo_url: 'https://hgit.services-prod.nsvcs.net/abc123',
  repo_branch: 'main',
}

const NETLIFY_GIT_URL = 'https://git.netlify.com/my-team/my-site.git'

const DRAFT_REF = /^refs\/netlify\/drafts\/[0-9a-f]{16}$/

const prepare = (source: RemoteSource, dir: string, overrides: Partial<PrepareOptions> = {}) =>
  prepareSourceCommit(source, {
    workingDir: dir,
    workTree: dir,
    objectStore: join(dir, '..', 'store.git'),
    production: false,
    message: 'Deploy from Netlify CLI',
    env: {},
    getFallbackIdentity: () => Promise.resolve({ name: 'Netlify User', email: 'user@example.com' }),
    ...overrides,
  })

const removeGitIdentity = async ({ root }: GitSandbox) => {
  const config = join(root, 'gitconfig')
  await git(root, 'config', '--file', config, '--remove-section', 'user')
  await git(root, 'config', '--file', config, 'user.useConfigOnly', 'true')
}

describe('resolveRemoteSource', () => {
  test.each([
    ['no build settings', undefined],
    ['an empty repository URL', { repo_url: '' }],
  ])('sets up Netlify Git for a project with %s', async (_, buildSettings) => {
    const { createDir } = await setup()
    const dir = await createDir('project')

    expect(await resolveRemoteSource({ siteInfo: getSiteInfo(buildSettings), workingDir: dir })).toEqual({
      kind: 'snapshot',
      repoUrl: NETLIFY_GIT_URL,
      productionBranch: 'main',
      repoMissing: true,
    })
  })

  test.each([
    ['provider', netlifyGitSettings],
    [
      'repository URL',
      { provider: 'manual', repo_url: 'https://git.netlify.com/my-team/my-site.git', repo_branch: 'main' },
    ],
  ])(
    'snapshots a Netlify Git project, identified by its %s, from a directory that is not one of its clones',
    async (_, buildSettings) => {
      const { createClone } = await setup()
      const dir = await createClone('project', { 'index.html': 'hi' })

      const source = await resolveRemoteSource({ siteInfo: getSiteInfo(buildSettings), workingDir: dir })

      expect(source).toEqual({
        kind: 'snapshot',
        productionBranch: 'main',
        repoUrl: NETLIFY_GIT_URL,
        repoMissing: false,
      })
    },
  )
})

describe('resolveRemoteSource for a clone of the Netlify Git repository', () => {
  const resolveClone = async (production?: boolean, change?: (dir: string) => Promise<void>) => {
    const { createClone } = await setup()
    const dir = await createClone('project', { 'index.html': 'hi' })
    await git(dir, 'remote', 'add', 'netlify', NETLIFY_GIT_URL)
    await change?.(dir)
    return resolveRemoteSource({ siteInfo: getSiteInfo(netlifyGitSettings), workingDir: dir, production })
  }

  test('pushes the clone through its Netlify Git remote', async () => {
    expect(await resolveClone()).toMatchObject({
      kind: 'clone',
      repoUrl: NETLIFY_GIT_URL,
      productionBranch: 'main',
      remoteName: 'netlify',
      clean: true,
    })
  })

  test("also recognises a remote at the project's own repository URL", async () => {
    const { createClone } = await setup()
    const dir = await createClone('project', { 'index.html': 'hi' })
    await git(dir, 'remote', 'add', 'netlify', netlifyGitSettings.repo_url)

    expect(await resolveRemoteSource({ siteInfo: getSiteInfo(netlifyGitSettings), workingDir: dir })).toMatchObject({
      kind: 'clone',
      remoteName: 'netlify',
    })
  })

  test('snapshots instead of pushing through a Netlify Git remote whose push URL is another repository', async () => {
    const { createClone, root } = await setup()
    const dir = await createClone('project', { 'index.html': 'hi' })
    await git(dir, 'remote', 'add', 'netlify', NETLIFY_GIT_URL)
    await git(dir, 'config', 'remote.netlify.pushurl', join(root, 'elsewhere.git'))

    expect(await resolveRemoteSource({ siteInfo: getSiteInfo(netlifyGitSettings), workingDir: dir })).toMatchObject({
      kind: 'snapshot',
    })
  })

  test("snapshots instead of pushing to another project's Netlify Git remote", async () => {
    const { createClone } = await setup()
    const dir = await createClone('project', { 'index.html': 'hi' })
    await git(dir, 'remote', 'add', 'netlify', 'https://git.netlify.com/my-team/other-site.git')

    expect(await resolveRemoteSource({ siteInfo: getSiteInfo(netlifyGitSettings), workingDir: dir })).toMatchObject({
      kind: 'snapshot',
    })
  })

  test('treats untracked files as changes, since drafts include them', async () => {
    expect(await resolveClone(false, (dir) => writeFiles(dir, { 'new.html': 'new' }))).toMatchObject({ clean: false })
  })

  test('refuses uncommitted changes for production', async () => {
    await expect(resolveClone(true, (dir) => writeFiles(dir, { 'index.html': 'v2' }))).rejects.toThrow(
      /You have uncommitted changes\. Commit them before deploying to production/,
    )
  })
})

describe('resolveRemoteSource for a project on a third-party git host', () => {
  const resolve = (dir: string, repoUrl: string, production?: boolean) =>
    resolveRemoteSource({
      siteInfo: getSiteInfo({ provider: 'github', repo_url: repoUrl, repo_branch: 'main' }),
      workingDir: dir,
      production,
    })

  test('builds the pushed HEAD of a clean clone from the provider', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Feature')
    await git(dir, 'push', '--quiet', '--set-upstream', 'origin', 'feature')
    const head = await git(dir, 'rev-parse', 'HEAD')

    const source = await resolve(dir, remote)

    expect(source).toEqual({
      kind: 'external',
      repoUrl: remote,
      head,
      branch: 'feature',
    })
    expect(await prepare(source, dir)).toEqual({ sha: head, branch: 'feature' })
  })

  test('builds the production branch from the provider for production', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    const head = await git(dir, 'rev-parse', 'HEAD')

    expect(await resolve(dir, remote, true)).toMatchObject({
      kind: 'external',
      head,
      branch: 'main',
    })
  })

  test('builds a commit pushed only to another branch for production, attributed to the production branch', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Feature')
    await git(dir, 'push', '--quiet', '--set-upstream', 'origin', 'feature')
    const head = await git(dir, 'rev-parse', 'HEAD')

    expect(await resolve(dir, remote, true)).toMatchObject({
      kind: 'external',
      head,
      branch: 'main',
    })
  })

  test("attributes the build to the upstream branch, even when it's named differently", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Feature')
    await git(dir, 'push', '--quiet', '--set-upstream', 'origin', 'feature:someone/feature')

    expect(await resolve(dir, remote)).toMatchObject({ branch: 'someone/feature' })
  })

  test('attributes the build to the same-named branch when there is no upstream', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Feature')
    await git(dir, 'push', '--quiet', 'origin', 'feature')

    expect(await resolve(dir, remote)).toMatchObject({ branch: 'feature' })
  })

  test("doesn't guess a branch for a draft when the commit is only on other branches", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Feature')
    await git(dir, 'push', '--quiet', 'origin', 'feature:other')

    await expect(resolve(dir, remote)).rejects.toThrow(/Couldn't tell which branch to build/)
    expect(await resolve(dir, remote, true)).toMatchObject({ branch: 'main' })
  })

  test('recognizes remote branches when a local branch is named like one', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'branch', 'origin/main')

    expect(await resolve(dir, remote)).toMatchObject({ branch: 'main' })
  })

  test('snapshots a pushed commit with untracked files, since the deploy must include them', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await writeFiles(dir, { 'scratch.txt': 'notes' })

    expect(await resolve(dir, remote)).toMatchObject({ kind: 'forge', branch: 'main', clean: false, untracked: 1 })
  })

  test("prefers the checked-out branch's upstream when several branches have the commit", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'push', '--quiet', 'origin', 'main:aaa')

    expect(await resolve(dir, remote)).toMatchObject({ branch: 'main' })
  })

  test("doesn't guess a branch for a draft from a detached HEAD", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--detach')

    await expect(resolve(dir, remote)).rejects.toThrow(/Couldn't tell which branch to build/)
    expect(await resolve(dir, remote, true)).toMatchObject({ branch: 'main' })
  })

  test('recognizes the provider remote in another URL form', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })

    expect(await resolve(dir, remote.replace(/\.git$/, ''))).toMatchObject({ kind: 'external' })
  })

  test.each([
    [
      'outside a clone',
      async (sandbox: GitSandbox) => sandbox.createDir('project', { 'index.html': 'v1' }),
      /isn't a clone of .+\. Run this from a clone of it\./,
    ],
    [
      'without a remote for the provider repository',
      async (sandbox: GitSandbox) => {
        const dir = await sandbox.createClone('project', { 'index.html': 'v1' })
        await git(dir, 'remote', 'remove', 'origin')
        await writeFiles(dir, { 'index.html': 'v2' })
        return dir
      },
      /has no remote for .+\. Run this from a clone of it, or add a remote for it\./,
    ],
    [
      'with HEAD pushed only to another remote',
      async (sandbox: GitSandbox) => {
        const dir = await sandbox.createClone('project', { 'index.html': 'v1' })
        const elsewhere = join(sandbox.root, 'elsewhere.git')
        await git(sandbox.root, 'init', '--bare', '--quiet', elsewhere)
        await git(dir, 'remote', 'set-url', 'origin', elsewhere)
        await git(dir, 'push', '--quiet', 'origin', 'main')
        return dir
      },
      /has no remote for .+\. Run this from a clone of it, or add a remote for it\./,
    ],
  ])('explains how to deploy %s', async (_, createProject, reason) => {
    const created = await setup()
    const dir = await createProject(created)

    const result = resolve(dir, created.remote)

    await expect(result).rejects.toThrow(RemoteBuildError)
    await expect(result).rejects.toThrow(reason)
  })
})

describe('resolveRemoteSource git check', () => {
  const resolveGitHub = (dir: string) =>
    resolveRemoteSource({
      siteInfo: getSiteInfo({ provider: 'github', repo_url: 'https://github.com/team/site', repo_branch: 'main' }),
      workingDir: dir,
    })

  test('fails with guidance when git is not installed', async () => {
    const { createDir } = await setup()
    const dir = await createDir('project')
    vi.stubEnv('PATH', await createDir('empty-bin'))

    await expect(resolveGitHub(dir)).rejects.toThrow(
      "--remote uses git, which isn't installed or isn't on your PATH. Install git, then deploy again.",
    )
  })

  test.skipIf(process.platform === 'win32')('fails with guidance when git is too old', async () => {
    const { createDir } = await setup()
    const bin = await createDir('bin', { git: '#!/bin/sh\necho "git version 2.12.5"\n' })
    await chmod(join(bin, 'git'), 0o755)
    vi.stubEnv('PATH', bin)

    await expect(resolveGitHub(await createDir('project'))).rejects.toThrow(
      '--remote needs git 2.13 or later, but you have 2.12.5. Update git, then deploy again.',
    )
  })
  test.skipIf(process.platform === 'win32')('needs a newer git for Netlify Git projects', async () => {
    const { createDir } = await setup()
    const bin = await createDir('bin', { git: '#!/bin/sh\necho "git version 2.30.9"\n' })
    await chmod(join(bin, 'git'), 0o755)
    vi.stubEnv('PATH', bin)

    await expect(
      resolveRemoteSource({ siteInfo: getSiteInfo(netlifyGitSettings), workingDir: await createDir('project') }),
    ).rejects.toThrow('--remote needs git 2.31 or later, but you have 2.30.9. Update git, then deploy again.')
  })
})

describe('snapshot', () => {
  const getSource = (remote: string): RemoteSource => ({
    kind: 'snapshot',
    repoUrl: remote,
    productionBranch: 'main',
    repoMissing: false,
  })

  test('production snapshots advance the production branch', async () => {
    const { createDir, remote } = await setup()
    const dir = await createDir('project', { 'index.html': 'v1' })

    const first = await prepare(getSource(remote), dir, { production: true })
    expect(first.pushedRef).toBe('refs/heads/main')
    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(first.sha)

    await writeFiles(dir, { 'index.html': 'v2' })
    const second = await prepare(getSource(remote), dir, { production: true })

    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(second.sha)
    expect(await git(remote, 'rev-parse', `${second.sha}^`)).toBe(first.sha)
    expect(second.diffSummary).toMatch(/1 file changed/)
  })

  test('drafts are pushed to their own ref on top of production', async () => {
    const { createDir, remote } = await setup()
    const dir = await createDir('project', { 'index.html': 'v1' })
    const production = await prepare(getSource(remote), dir, { production: true })

    await writeFiles(dir, { 'index.html': 'draft' })
    const draft = await prepare(getSource(remote), dir, { message: 'Try a thing' })

    expect(draft.pushedRef).toMatch(DRAFT_REF)
    expect(await git(remote, 'rev-parse', draft.pushedRef ?? '')).toBe(draft.sha)
    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(production.sha)
    expect(await git(remote, 'rev-parse', `${draft.sha}^`)).toBe(production.sha)
    expect(await git(remote, 'log', '-1', '--format=%s', draft.sha)).toBe('Try a thing')
  })

  test('notifies before pushing, so builds already known for the commit can be told apart', async () => {
    const { createDir, remote } = await setup()
    const dir = await createDir('project', { 'index.html': 'v1' })
    const seen: { sha: string; pushed: boolean }[] = []

    const { sha } = await prepare(getSource(remote), dir, {
      production: true,
      beforePush: async (commitSha) => {
        const pushed = await git(remote, 'rev-parse', '--verify', '--quiet', 'refs/heads/main').then(
          () => true,
          () => false,
        )
        seen.push({ sha: commitSha, pushed })
      },
    })

    expect(seen).toEqual([{ sha, pushed: false }])
  })

  test('falls back to the Netlify user as author when git has no identity', async () => {
    const created = await setup()
    await removeGitIdentity(created)
    const dir = await created.createDir('project', { 'index.html': 'v1' })

    const { sha } = await prepare(getSource(created.remote), dir)

    expect(await git(created.remote, 'log', '-1', '--format=%an <%ae>', sha)).toBe('Netlify User <user@example.com>')
  })
})

describe('clone', () => {
  const getSource = async (dir: string, clean = true): Promise<RemoteSource> => ({
    kind: 'clone',
    repoUrl: NETLIFY_GIT_URL,
    productionBranch: 'main',
    remoteName: 'origin',
    head: await git(dir, 'rev-parse', 'HEAD'),
    clean,
  })

  test('production pushes HEAD to the production branch', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Update')
    const head = await git(dir, 'rev-parse', 'HEAD')

    expect(await prepare(await getSource(dir), dir, { production: true })).toEqual({
      sha: head,
      pushedRef: 'refs/heads/main',
    })
    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(head)
  })

  test('production refuses when there is nothing new to push', async () => {
    const { createClone } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })

    await expect(prepare(await getSource(dir), dir, { production: true })).rejects.toThrow(/already at .*nothing new/)
  })

  test('production asks to pull when Netlify Git has commits the clone lacks', async () => {
    const { createClone, remote, createDir } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    const other = await createDir('other')
    await git(other, 'clone', '--quiet', remote, '.')
    await writeFiles(other, { 'index.html': 'theirs' })
    await git(other, 'commit', '--quiet', '--all', '--message', 'Theirs')
    await git(other, 'push', '--quiet')
    await writeFiles(dir, { 'index.html': 'ours' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Ours')

    await expect(prepare(await getSource(dir), dir, { production: true })).rejects.toThrow(/Pull them/)
  })

  test('drafts of a clean tree push HEAD as is, to a new ref each time', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    const head = await git(dir, 'rev-parse', 'HEAD')

    const first = await prepare(await getSource(dir), dir)
    const second = await prepare(await getSource(dir), dir)

    expect(first).toEqual({ sha: head, pushedRef: expect.stringMatching(DRAFT_REF) as string })
    expect(second.pushedRef).not.toBe(first.pushedRef)
    expect(await git(remote, 'rev-parse', second.pushedRef ?? '')).toBe(head)
  })

  test('drafts of a dirty tree commit it on top of HEAD without touching the clone', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2', 'new.html': 'new' })
    const head = await git(dir, 'rev-parse', 'HEAD')
    const status = await git(dir, 'status', '--porcelain')

    const draft = await prepare(await getSource(dir, false), dir)

    expect(await git(remote, 'rev-parse', `${draft.sha}^`)).toBe(head)
    expect(await listTree(remote, draft.sha)).toEqual(['index.html', 'new.html'])
    expect(await git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(dir, 'status', '--porcelain')).toBe(status)
  })
})

describe('forge', () => {
  const resolveForge = (dir: string, repoUrl: string, production = false) =>
    resolveRemoteSource({
      siteInfo: getSiteInfo({ provider: 'github', repo_url: repoUrl, repo_branch: 'main' }),
      workingDir: dir,
      production,
    })

  const listRefs = async (repo: string) => (await git(repo, 'for-each-ref', '--format=%(refname)')).split('\n').sort()

  const hashFile = async (path: string) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex')

  const snapshotClone = async (dir: string) => ({
    head: await git(dir, 'rev-parse', 'HEAD'),
    status: await git(dir, 'status', '--porcelain'),
    index: await hashFile(join(dir, '.git', 'index')),
    config: await hashFile(join(dir, '.git', 'config')),
    refs: await git(dir, 'for-each-ref'),
  })

  test.each([
    [
      'uncommitted changes',
      async (dir: string) => {
        await writeFiles(dir, { 'index.html': 'v2' })
      },
      { clean: false, untracked: 0 },
    ],
    [
      'an unpushed commit',
      async (dir: string) => {
        await writeFiles(dir, { 'index.html': 'v2' })
        await git(dir, 'commit', '--quiet', '--all', '--message', 'Unpushed')
      },
      { clean: true, untracked: 0 },
    ],
    [
      'an unpushed commit and untracked files',
      async (dir: string) => {
        await git(dir, 'commit', '--quiet', '--allow-empty', '--message', 'Unpushed')
        await writeFiles(dir, { 'new.html': 'new' })
      },
      { clean: false, untracked: 1 },
    ],
  ])('pushes to the host for %s', async (_, change, state) => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'remote', 'add', 'upstream', remote)
    await change(dir)

    expect(await resolveForge(dir, remote)).toEqual({
      kind: 'forge',
      repoUrl: remote,
      remoteName: 'origin',
      head: await git(dir, 'rev-parse', 'HEAD'),
      branch: 'main',
      ...state,
      prePushHook: false,
    })
  })

  test("attributes a draft to the checked-out branch's upstream", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await git(dir, 'push', '--quiet', '--set-upstream', 'origin', 'feature:someone/feature')
    await writeFiles(dir, { 'index.html': 'v2' })

    expect(await resolveForge(dir, remote)).toMatchObject({ kind: 'forge', branch: 'someone/feature' })
  })

  test.each([
    ['a branch the host does not have', (dir: string) => git(dir, 'switch', '--quiet', '--create', 'feature')],
    ['a detached HEAD', (dir: string) => git(dir, 'switch', '--quiet', '--detach')],
  ])('attributes a draft from %s to the production branch', async (_, checkout) => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await checkout(dir)
    await writeFiles(dir, { 'index.html': 'v2' })

    expect(await resolveForge(dir, remote)).toMatchObject({ kind: 'forge', branch: 'main' })
  })

  test("pushes uncommitted changes on top of HEAD to a hidden draft ref, honoring the clone's ignore rules and leaving it untouched", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1', 'old.html': 'old', '.gitignore': 'dist/\n' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await git(dir, 'push', '--quiet', '--set-upstream', 'origin', 'feature')
    await writeFiles(dir, {
      'index.html': 'v2',
      'new.html': 'new',
      'dist/app.js': 'built',
      'secret.txt': 'local only',
      '.git/info/exclude': 'secret.txt\n',
    })
    await rm(join(dir, 'old.html'))
    const head = await git(dir, 'rev-parse', 'HEAD')
    const before = await snapshotClone(dir)
    const hostRefs = await listRefs(remote)

    const commit = await prepare(await resolveForge(dir, remote), dir)

    expect(commit).toMatchObject({
      branch: 'feature',
      pushedRef: expect.stringMatching(DRAFT_REF) as string,
    })
    expect(commit.diffSummary).toMatch(/3 files changed/)
    expect(await git(remote, 'rev-parse', commit.pushedRef ?? '')).toBe(commit.sha)
    expect(await git(remote, 'rev-parse', `${commit.sha}^`)).toBe(head)
    expect(await listTree(remote, commit.sha)).toEqual(['.gitignore', 'index.html', 'new.html'])
    expect(await git(remote, 'show', `${commit.sha}:index.html`)).toBe('v2')
    expect(await listRefs(remote)).toEqual([...hostRefs, commit.pushedRef].sort())
    expect(await snapshotClone(dir)).toEqual(before)
    await expect(git(dir, 'cat-file', '-e', commit.sha)).rejects.toThrow()
  })

  test('pushes production snapshots to a hidden production ref, attributed to the production branch', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'switch', '--quiet', '--create', 'feature')
    await writeFiles(dir, { 'index.html': 'v2' })
    const main = await git(remote, 'rev-parse', 'refs/heads/main')

    const commit = await prepare(await resolveForge(dir, remote, true), dir, { production: true })

    expect(commit.branch).toBe('main')
    expect(commit.pushedRef).toMatch(/^refs\/netlify\/production\/[0-9a-f]{16}$/)
    expect(await git(remote, 'rev-parse', commit.pushedRef ?? '')).toBe(commit.sha)
    expect(await git(remote, 'rev-parse', 'refs/heads/main')).toBe(main)
  })

  test("pushes only the hidden ref, even with the clone's push.followTags", async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'config', 'push.followTags', 'true')
    await git(dir, 'commit', '--quiet', '--allow-empty', '--message', 'Release')
    await git(dir, 'tag', '--annotate', 'v1.0.0', '--message', 'v1.0.0')

    const commit = await prepare(await resolveForge(dir, remote), dir)

    expect(await git(remote, 'for-each-ref', '--format=%(refname)', 'refs/netlify', 'refs/tags')).toBe(commit.pushedRef)
  })

  test('pushes an unpushed HEAD of a clean clone as is', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await writeFiles(dir, { 'index.html': 'v2' })
    await git(dir, 'commit', '--quiet', '--all', '--message', 'Unpushed')
    const head = await git(dir, 'rev-parse', 'HEAD')

    const commit = await prepare(await resolveForge(dir, remote), dir)

    expect(commit).toMatchObject({ sha: head, diffSummary: undefined })
    expect(await git(remote, 'rev-parse', commit.pushedRef ?? '')).toBe(head)
  })

  test('accepts a push URL that is another form of the same repository', async () => {
    const { createClone } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'remote', 'set-url', 'origin', 'https://forge.example/team/site.git')
    await git(dir, 'config', 'remote.origin.pushurl', 'git@forge.example:team/site.git')
    await writeFiles(dir, { 'index.html': 'v2' })

    expect(await resolveForge(dir, 'https://forge.example/team/site')).toMatchObject({
      kind: 'forge',
      remoteName: 'origin',
    })
  })

  test.each([
    ['pushurl', (dir: string, elsewhere: string) => git(dir, 'config', 'remote.origin.pushurl', elsewhere)],
    [
      'pushInsteadOf',
      async (dir: string, elsewhere: string) =>
        git(dir, 'config', `url.${elsewhere}.pushInsteadOf`, await git(dir, 'remote', 'get-url', 'origin')),
    ],
  ])('never pushes through a remote whose %s points at another repository', async (_, redirect) => {
    const { createClone, remote, root } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    const elsewhere = join(root, 'elsewhere.git')
    await git(root, 'init', '--bare', '--quiet', elsewhere)
    await redirect(dir, elsewhere)
    await writeFiles(dir, { 'index.html': 'v2' })

    await expect(resolveForge(dir, remote)).rejects.toThrow(
      `Your "origin" remote pushes to ${elsewhere}, not ${remote}`,
    )
    expect(await git(elsewhere, 'for-each-ref')).toBe('')
  })

  test('pushes through another remote for the repository when origin pushes elsewhere', async () => {
    const { createClone, remote, root } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'config', 'remote.origin.pushurl', join(root, 'elsewhere.git'))
    await git(dir, 'remote', 'add', 'upstream', remote)
    await writeFiles(dir, { 'index.html': 'v2' })

    const source = await resolveForge(dir, remote)
    const commit = await prepare(source, dir)

    expect(source).toMatchObject({ remoteName: 'upstream' })
    expect(await git(remote, 'rev-parse', commit.pushedRef ?? '')).toBe(commit.sha)
  })

  test.skipIf(process.platform === 'win32')(
    'keeps whatever a pre-push hook writes in the clone, whose refs point at it',
    async () => {
      const { createClone, createDir, remote } = await setup()
      const dir = await createClone('project', { 'index.html': 'v1' })
      const other = await createDir('other')
      await git(other, 'clone', '--quiet', remote, '.')
      await git(other, 'commit', '--quiet', '--allow-empty', '--message', 'Theirs')
      await git(other, 'push', '--quiet')
      await writeFiles(dir, {
        'index.html': 'v2',
        '.git/hooks/pre-push': '#!/bin/sh\ngit fetch --quiet origin main\n',
      })
      await chmod(join(dir, '.git', 'hooks', 'pre-push'), 0o755)

      const source = await resolveForge(dir, remote)
      await prepare(source, dir)

      expect(source).toMatchObject({ prePushHook: true })
      expect(await git(dir, 'rev-parse', 'origin/main')).toBe(await git(remote, 'rev-parse', 'main'))
      await expect(git(dir, 'fsck', '--no-dangling')).resolves.toBe('')
    },
  )

  test('reports a pre-push hook installed through core.hooksPath', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await git(dir, 'config', 'core.hooksPath', '.husky')
    await writeFiles(dir, { '.husky/pre-push': 'npm test\n', 'index.html': 'v2' })

    expect(await resolveForge(dir, remote)).toMatchObject({ prePushHook: true })
  })

  test.skipIf(process.platform === 'win32')('snapshots a clone whose path contains the path delimiter', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('client:demo', { 'index.html': 'v1' })
    await writeFiles(dir, { 'index.html': 'v2' })

    const commit = await prepare(await resolveForge(dir, remote), dir)

    expect(await git(remote, 'show', `${commit.sha}:index.html`)).toBe('v2')
  })

  test('snapshots the whole clone from a subdirectory or a linked worktree', async () => {
    const { createClone, remote, root } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1', 'site/page.html': 'v1' })
    const worktree = join(root, 'worktree')
    await git(dir, 'worktree', 'add', '--quiet', '-b', 'other', worktree)
    await git(worktree, 'push', '--quiet', '--set-upstream', 'origin', 'other')
    await writeFiles(worktree, { 'index.html': 'from the worktree', 'site/page.html': 'v2' })
    const workingDir = join(worktree, 'site')

    const commit = await prepare(await resolveForge(workingDir, remote), workingDir)

    expect(commit.branch).toBe('other')
    expect(await git(remote, 'show', `${commit.sha}:index.html`)).toBe('from the worktree')
    expect(await git(remote, 'show', `${commit.sha}:site/page.html`)).toBe('v2')
  })

  test('falls back to the Netlify user as author when git has no identity', async () => {
    const created = await setup()
    const dir = await created.createClone('project', { 'index.html': 'v1' })
    await removeGitIdentity(created)
    await writeFiles(dir, { 'index.html': 'v2' })

    const { sha } = await prepare(await resolveForge(dir, created.remote), dir)

    expect(await git(created.remote, 'log', '-1', '--format=%an <%ae>', sha)).toBe('Netlify User <user@example.com>')
  })

  test.skipIf(process.platform === 'win32')('fails clearly when the push is rejected', async () => {
    const { createClone, remote } = await setup()
    const dir = await createClone('project', { 'index.html': 'v1' })
    await writeFiles(dir, { 'index.html': 'v2', '.git/hooks/pre-push': '#!/bin/sh\necho "nope" >&2\nexit 1\n' })
    await chmod(join(dir, '.git', 'hooks', 'pre-push'), 0o755)

    await expect(prepare(await resolveForge(dir, remote), dir)).rejects.toThrow(
      new RegExp(`Couldn't push to ${remote} through your "origin" remote\\..*nope`, 's'),
    )
  })
})

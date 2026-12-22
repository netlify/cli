import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { checkOutRef } from '../../../../src/commands/clone/clone.js'

const execFileAsync = promisify(execFile)

describe('checkOutRef', () => {
  let rootDir: string
  let remoteDir: string
  let repoDir: string
  let commits: { main: string; branch: string; unreachable: string }

  const git = async (cwd: string, ...args: string[]): Promise<string> => {
    const { stdout } = await execFileAsync('git', args, { cwd })
    return stdout.trim()
  }

  const commit = async (cwd: string, message: string): Promise<string> => {
    await git(cwd, 'commit', '--allow-empty', '-m', message)
    return await git(cwd, 'rev-parse', 'HEAD')
  }

  const currentBranch = () => git(repoDir, 'rev-parse', '--abbrev-ref', 'HEAD')
  const headCommit = () => git(repoDir, 'rev-parse', 'HEAD')

  beforeEach(async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com')
    vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com')

    rootDir = await mkdtemp(join(tmpdir(), 'netlify-clone-ref-'))
    remoteDir = join(rootDir, 'remote.git')
    repoDir = join(rootDir, 'repo')
    const seedDir = join(rootDir, 'seed')

    await git(rootDir, 'init', '--bare', '-b', 'main', remoteDir)
    await git(rootDir, 'init', '-b', 'main', seedDir)

    const main = await commit(seedDir, 'on main')
    await git(seedDir, 'tag', 'v1.0.0')
    await git(seedDir, 'tag', 'same-name')
    await git(seedDir, 'branch', 'same-name')
    await git(seedDir, 'checkout', '-b', 'feature/one')
    const branch = await commit(seedDir, 'on branch')
    await git(seedDir, 'branch', '-f', 'same-name')
    await git(seedDir, 'checkout', '--detach')
    // The hidden ref points at a child because servers always serve the commits their refs point at.
    const unreachable = await commit(seedDir, 'unreachable')
    await commit(seedDir, 'child of unreachable')
    commits = { main, branch, unreachable }

    await git(seedDir, 'push', remoteDir, 'refs/heads/*:refs/heads/*', 'refs/tags/*:refs/tags/*')
    await git(seedDir, 'push', remoteDir, 'HEAD:refs/hidden/one')

    // A plain path would hardlink every object, including the unreachable commit.
    await git(rootDir, 'clone', pathToFileURL(remoteDir).href, repoDir)
    // Protocol v2 servers serve any commit by SHA whatever `uploadpack.allowAnySHA1InWant` says.
    await git(repoDir, 'config', 'protocol.version', '0')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(rootDir, { force: true, recursive: true, maxRetries: 3 })
  })

  it('checks out a remote branch as a local tracking branch', async () => {
    await expect(checkOutRef(repoDir, 'feature/one')).resolves.toContain('branch')

    expect(await currentBranch()).toBe('feature/one')
    expect(await headCommit()).toBe(commits.branch)
    expect(await git(repoDir, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/one')
  })

  it('stays on the default branch when asked for it', async () => {
    await checkOutRef(repoDir, 'main')

    expect(await currentBranch()).toBe('main')
    expect(await git(repoDir, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main')
  })

  it('prefers a branch over a tag of the same name', async () => {
    await checkOutRef(repoDir, 'same-name')

    expect(await git(repoDir, 'symbolic-ref', 'HEAD')).toBe('refs/heads/same-name')
    expect(await headCommit()).toBe(commits.branch)
  })

  it('detaches at a tag', async () => {
    await checkOutRef(repoDir, 'feature/one')
    await expect(checkOutRef(repoDir, 'v1.0.0')).resolves.toContain('tag')

    expect(await currentBranch()).toBe('HEAD')
    expect(await headCommit()).toBe(commits.main)
  })

  it.each([
    ['full', 40],
    ['abbreviated', 10],
  ])('detaches at a commit given its %s SHA', async (_, length) => {
    await expect(checkOutRef(repoDir, commits.branch.slice(0, length))).resolves.toContain('commit')

    expect(await currentBranch()).toBe('HEAD')
    expect(await headCommit()).toBe(commits.branch)
  })

  it('fetches a commit that the clone does not have', async () => {
    await git(remoteDir, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
    await expect(git(repoDir, 'cat-file', '-e', commits.unreachable)).rejects.toThrow()

    await checkOutRef(repoDir, commits.unreachable)

    expect(await currentBranch()).toBe('HEAD')
    expect(await headCommit()).toBe(commits.unreachable)
  })

  it('fails on the default branch when the server refuses to serve the commit', async () => {
    await expect(checkOutRef(repoDir, commits.unreachable)).rejects.toThrow(
      'No branch, tag or commit with that name was found',
    )

    expect(await currentBranch()).toBe('main')
  })

  it.each(['does-not-exist', 'HEAD', 'main~0', 'v1.0.0^{commit}', 'origin/main', 'deadbeef', 'f'.repeat(40)])(
    'fails on the default branch given %j',
    async (ref) => {
      await expect(checkOutRef(repoDir, ref)).rejects.toThrow('No branch, tag or commit with that name was found')

      expect(await currentBranch()).toBe('main')
    },
  )
})

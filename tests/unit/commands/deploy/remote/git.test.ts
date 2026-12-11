import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  commitWorkTree,
  fetchBranchHead,
  getHead,
  getRemoteBranchesContaining,
  getWorkTreeStatus,
  NonFastForwardError,
  openObjectStore,
  pushCommit,
  type GitCommand,
} from '../../../../../src/commands/deploy/remote/git.js'
import { createGitSandbox, git, listTree, writeFiles, type GitSandbox } from '../../../../utils/git.js'

let sandbox: GitSandbox

beforeEach(async () => {
  sandbox = await createGitSandbox()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await sandbox.cleanup()
})

describe('commitWorkTree in an object store', () => {
  const openStore = (project: string, options?: Parameters<typeof openObjectStore>[2]) =>
    openObjectStore(join(sandbox.root, 'store.git'), project, options)

  test('commits the project as its ignore rules see it', async () => {
    const project = await sandbox.createDir('project', {
      '.gitignore': 'dist/\n',
      'index.html': '<h1>Hi</h1>',
      'src/app.ts': 'export {}',
      'dist/app.js': 'built',
    })

    const sha = await commitWorkTree(await openStore(project), { parent: '', message: 'Snapshot' })

    expect(await listTree(join(sandbox.root, 'store.git'), sha)).toEqual(['.gitignore', 'index.html', 'src/app.ts'])
  })

  test('applies default exclusions even when the project has a .gitignore', async () => {
    const project = await sandbox.createDir('project', {
      // What `netlify link` writes into a project that had none.
      '.gitignore': '# Local Netlify folder\n.netlify\n',
      'index.html': '<h1>Hi</h1>',
      'node_modules/dep/index.js': 'dep',
      '.next/server.js': 'built',
      'debug.log': 'log',
      '.pnp.cjs': 'pnp',
      '.yarn/cache/dep.zip': 'zip',
      '.hg/store': 'hg',
      '.env': 'SECRET=1',
      '.netlify/state.json': '{}',
    })

    const sha = await commitWorkTree(await openStore(project), { parent: '', message: 'Snapshot' })

    expect(await listTree(join(sandbox.root, 'store.git'), sha)).toEqual(['.gitignore', 'index.html'])
  })

  test('lets the project re-include a default exclusion', async () => {
    const project = await sandbox.createDir('project', { '.gitignore': '!.next/\n', '.next/app.js': 'built' })

    const sha = await commitWorkTree(await openStore(project), { parent: '', message: 'Snapshot' })

    expect(await listTree(join(sandbox.root, 'store.git'), sha)).toEqual(['.gitignore', '.next/app.js'])
  })

  // Each can be real content (a `build/` scripts dir, a `coverage/` page, committed `dist/`) that the build needs.
  test('keeps dist/, build/ and coverage/ unless the project ignores them', async () => {
    const project = await sandbox.createDir('project', {
      'dist/app.js': 'a',
      'build/deploy.sh': 'b',
      'coverage/index.html': 'c',
    })

    const sha = await commitWorkTree(await openStore(project), { parent: '', message: 'Snapshot' })

    expect(await listTree(join(sandbox.root, 'store.git'), sha)).toEqual([
      'build/deploy.sh',
      'coverage/index.html',
      'dist/app.js',
    ])
  })

  test("ignores the user's init.templateDir", async () => {
    const template = await sandbox.createDir('template', { 'hooks/pre-push': '#!/bin/sh\nexit 1\n' })
    const project = await sandbox.createDir('project', { 'index.html': 'v1' })
    vi.stubEnv('GIT_TEMPLATE_DIR', template)

    const store = await openStore(project)

    expect(existsSync(join(sandbox.root, 'store.git', 'hooks', 'pre-push'))).toBe(false)
    await expect(commitWorkTree(store, { parent: '', message: 'Snapshot' })).resolves.toMatch(/^[0-9a-f]{40}$/)
  })

  test("leaves the user's own repository untouched", async () => {
    const project = await sandbox.createClone('project', { 'index.html': 'v1' })
    await writeFiles(project, { 'index.html': 'v2', 'new.html': 'new' })
    await git(project, 'add', 'new.html')
    const before = {
      head: await git(project, 'rev-parse', 'HEAD'),
      status: await git(project, 'status', '--porcelain'),
      refs: await git(project, 'for-each-ref'),
      config: await readFile(join(project, '.git', 'config'), 'utf8'),
    }

    const sha = await commitWorkTree(await openStore(project), { parent: '', message: 'Snapshot' })

    expect(await listTree(join(sandbox.root, 'store.git'), sha)).toEqual(['index.html', 'new.html'])
    expect(await git(project, 'rev-parse', 'HEAD')).toBe(before.head)
    expect(await git(project, 'status', '--porcelain')).toBe(before.status)
    expect(await git(project, 'for-each-ref')).toBe(before.refs)
    expect(await readFile(join(project, '.git', 'config'), 'utf8')).toBe(before.config)
    await expect(git(project, 'cat-file', '-e', sha)).rejects.toThrow()
  })

  test('keeps tracked files that are now ignored when starting from a base commit', async () => {
    const project = await sandbox.createClone('project', { 'index.html': 'v1', 'generated.json': '{}' })
    await writeFiles(project, { '.gitignore': 'generated.json\n', 'index.html': 'v2' })
    const head = await git(project, 'rev-parse', 'HEAD')

    const sha = await commitWorkTree({ cwd: project }, { parent: head, base: head, message: 'Draft' })

    expect(await listTree(project, sha)).toEqual(['.gitignore', 'generated.json', 'index.html'])
    expect(await git(project, 'rev-parse', `${sha}^`)).toBe(head)
    expect(await git(project, 'show', `${sha}:index.html`)).toBe('v2')
  })

  test('leaves out credentials and local state at any depth, even from a subdirectory', async () => {
    const project = await sandbox.createClone('project', { 'app/index.html': 'v1' })
    await writeFiles(project, {
      '.env': 'A=1',
      '.env.local': 'A=2',
      'app/.env': 'A=3',
      'app/.env.production.local': 'A=4',
      'app/.netlify/state.json': '{}',
      '.env.production': 'PUBLIC=1',
      'new.html': 'new',
    })
    const head = await git(project, 'rev-parse', 'HEAD')

    const sha = await commitWorkTree({ cwd: join(project, 'app') }, { parent: head, base: head, message: 'Draft' })

    expect(await listTree(project, sha)).toEqual(['.env.production', 'app/index.html', 'new.html'])
  })

  test('passes its environment to git', async () => {
    const project = await sandbox.createDir('project', { 'index.html': 'v1' })
    const ctx = await openStore(project, {
      env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'From Env' },
    })

    const sha = await commitWorkTree(ctx, { parent: '', message: 'Snapshot' })

    expect(await git(join(sandbox.root, 'store.git'), 'log', '-1', '--format=%an', sha)).toBe('From Env')
  })
})

describe('pushing', () => {
  test("fetchBranchHead returns '' until the branch exists, then its commit", async () => {
    const project = await sandbox.createDir('project', { 'index.html': 'v1' })
    const ctx = await openObjectStore(join(sandbox.root, 'store.git'), project)

    expect(await fetchBranchHead(ctx, sandbox.remote, 'main')).toBe('')

    const sha = await commitWorkTree(ctx, { parent: '', message: 'First' })
    await pushCommit(ctx, sandbox.remote, sha, 'refs/heads/main')

    expect(await fetchBranchHead(ctx, sandbox.remote, 'main')).toBe(sha)
  })

  test('pushCommit throws NonFastForwardError when the remote has moved on', async () => {
    const project = await sandbox.createDir('project', { 'index.html': 'v1' })
    const ctx = await openObjectStore(join(sandbox.root, 'store.git'), project)
    const first = await commitWorkTree(ctx, { parent: '', message: 'First' })
    await pushCommit(ctx, sandbox.remote, first, 'refs/heads/main')
    const second = await commitWorkTree(ctx, { parent: first, message: 'Second' })
    await pushCommit(ctx, sandbox.remote, second, 'refs/heads/main')

    await writeFiles(project, { 'index.html': 'v3' })
    const stale = await commitWorkTree(ctx, { parent: first, message: 'Stale' })

    await expect(pushCommit(ctx, sandbox.remote, stale, 'refs/heads/main')).rejects.toBeInstanceOf(NonFastForwardError)
  })
})

describe('inspecting a clone', () => {
  test('reports every git command to the observer', async () => {
    const project = await sandbox.createDir('project', { 'index.html': 'v1' })
    const commands: GitCommand[] = []
    const ctx = { cwd: project, onCommand: (command: GitCommand) => commands.push(command) }

    expect(await getHead(ctx)).toBe('')
    await expect(getWorkTreeStatus(ctx)).rejects.toThrow()

    expect(commands.map(({ args }) => args[0])).toEqual(['rev-parse', 'status'])
    const failedStatus = commands.at(-1)
    expect(failedStatus).toMatchObject({ cwd: project, exitCode: 128 })
    expect(failedStatus?.stderr).toMatch(/not a git repository/)
  })

  test('getRemoteBranchesContaining lists remote-tracking branches with the commit', async () => {
    const project = await sandbox.createClone('project', { 'index.html': 'v1' })
    const head = await git(project, 'rev-parse', 'HEAD')

    expect(await getRemoteBranchesContaining({ cwd: project }, head)).toEqual(['origin/main'])

    await writeFiles(project, { 'index.html': 'v2' })
    await git(project, 'commit', '--quiet', '--all', '--message', 'Unpushed')
    const unpushed = await git(project, 'rev-parse', 'HEAD')

    expect(await getRemoteBranchesContaining({ cwd: project }, unpushed)).toEqual([])
  })
})

import { execFile, type ExecFileException } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import semver from 'semver'

const execFileAsync = promisify(execFile)

export interface GitCommand {
  args: string[]
  cwd: string
  exitCode: number
  stderr: string
}

export type GitCommandObserver = (command: GitCommand) => void

export interface GitContext {
  cwd: string
  env?: Record<string, string>
  onCommand?: GitCommandObserver
}

export interface GitIdentity {
  name: string
  email: string
}

export class NonFastForwardError extends Error {
  override readonly name = 'NonFastForwardError'
}

// Never newly staged, even if the project's `.gitignore` misses them. Already-tracked files are still committed,
// since a clean draft pushes HEAD as is.
const NEVER_COMMITTED = [
  '.git-credentials',
  '.git-credentials.lock',
  '.gitconfig',
  '.gitconfig.lock',
  '.gitcookies',
  '.netlify/',
  '.env',
  '.env.local',
  '.env.*.local',
]

// Pathspecs rather than ignore rules, so a clone's own config stays untouched. `top` makes `**/` match from the
// repository root even when the CLI runs in a subdirectory.
const NEVER_COMMITTED_PATHSPECS = NEVER_COMMITTED.flatMap((pattern) => {
  const name = pattern.replace(/\/$/, '')
  return [`:(top,exclude,glob)**/${name}`, `:(top,exclude,glob)**/${name}/**`]
})

// Always applied, since `netlify link` creates a bare `.gitignore` that would otherwise switch these off.
// Unanchored names also match inside monorepo packages; a leading `/` marks tools that only write at the root.
// Mirrors `--upload-source-zip`. A project's `.gitignore` outranks this file, so it can re-include with `!.next/`.
const DEFAULT_EXCLUDED = [
  ...NEVER_COMMITTED,
  'node_modules/',
  '.next/',
  '.nuxt/',
  '.output/',
  '.vercel/',
  '__pycache__/',
  '.venv/',
  'venv/',
  '/.yarn/cache/',
  '/.pnp.*',
  '/.hg/',
  '.svn/',
  'CVS/',
  '.cache/',
  '.tmp/',
  '.temp/',
  '.nyc_output/',
  '*.log',
  '.DS_Store',
  'Thumbs.db',
]

// `code` is the exit code once git ran, or a string like ENOENT when it couldn't start.
const isFailedCommand = (error: unknown): error is ExecFileException & { code: number } =>
  error instanceof Error && 'code' in error && typeof error.code === 'number'

const run = async (ctx: GitContext, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
  let result: { exitCode: number; stdout: string; stderr: string }
  try {
    // GIT_OPTIONAL_LOCKS keeps read-only commands like `git status` from refreshing the user's index.
    // https://git-scm.com/docs/git#Documentation/git.txt-GITOPTIONALLOCKS
    const env = { ...process.env, ...ctx.env, GIT_OPTIONAL_LOCKS: '0' }
    const { stdout, stderr } = await execFileAsync('git', args, { cwd: ctx.cwd, env })
    result = { exitCode: 0, stdout, stderr }
  } catch (error) {
    if (!isFailedCommand(error)) {
      throw new Error(`Couldn't run git: ${String(error)}`, { cause: error })
    }
    result = { exitCode: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
  ctx.onCommand?.({ args, cwd: ctx.cwd, exitCode: result.exitCode, stderr: result.stderr.trimEnd() })
  return result
}

export const git = async (ctx: GitContext, args: string[]): Promise<string> => {
  const { exitCode, stdout, stderr } = await run(ctx, args)
  if (exitCode !== 0) {
    throw new Error(`git ${args[0]} failed: ${stderr.trimEnd() || stdout}`)
  }
  return stdout.trim()
}

export const tryGit = async (ctx: GitContext, args: string[]): Promise<string> => {
  const { exitCode, stdout } = await run(ctx, args)
  return exitCode === 0 ? stdout.trim() : ''
}

export interface Remote {
  name: string
  url: string
  /** Where a push by this remote's name goes: `pushurl` and `pushInsteadOf` can make it differ from `url`. */
  pushUrls: string[]
}

export const getRemotes = async (ctx: GitContext): Promise<Remote[]> => {
  const names = (await tryGit(ctx, ['remote'])).split('\n').filter(Boolean)
  return Promise.all(
    names.map(async (name) => ({
      name,
      url: await git(ctx, ['remote', 'get-url', name]),
      pushUrls: (await git(ctx, ['remote', 'get-url', '--push', '--all', name])).split('\n').filter(Boolean),
    })),
  )
}

export const getHead = (ctx: GitContext): Promise<string> => tryGit(ctx, ['rev-parse', '--verify', 'HEAD'])

export const getGitVersion = async (ctx: GitContext): Promise<string> => {
  const output = await tryGit(ctx, ['version']).catch(() => '')
  return semver.coerce(output)?.version ?? ''
}

// Full ref names, since short ones become ambiguous when a local branch is named like a remote one
// (e.g. `origin/main`).
const stripRefPrefix = (ref: string, prefix: string) => (ref.startsWith(prefix) ? ref.slice(prefix.length) : '')

export const getCurrentBranch = async (ctx: GitContext): Promise<string> =>
  stripRefPrefix(await tryGit(ctx, ['symbolic-ref', '--quiet', 'HEAD']), 'refs/heads/')

export const getUpstream = async (ctx: GitContext): Promise<string> =>
  stripRefPrefix(await tryGit(ctx, ['rev-parse', '--symbolic-full-name', '@{upstream}']), 'refs/remotes/')

export const getWorkTreeStatus = async (ctx: GitContext): Promise<{ hasChanges: boolean; untracked: string[] }> => {
  const lines = (await git(ctx, ['status', '--porcelain', '--untracked-files=normal'])).split('\n').filter(Boolean)
  return {
    hasChanges: lines.some((line) => !line.startsWith('?? ')),
    untracked: lines.filter((line) => line.startsWith('?? ')).map((line) => line.slice(3)),
  }
}

const listRemoteBranches = async (ctx: GitContext, filter: string[]): Promise<string[]> => {
  const output = await tryGit(ctx, ['branch', '--remotes', ...filter, '--format=%(refname:lstrip=2)'])
  return output.split('\n').filter((name) => name !== '' && !name.endsWith('/HEAD'))
}

export const getRemoteBranchesContaining = (ctx: GitContext, sha: string): Promise<string[]> =>
  listRemoteBranches(ctx, ['--contains', sha])

export const getRemoteBranches = (ctx: GitContext): Promise<string[]> => listRemoteBranches(ctx, [])

const initBareRepository = async (ctx: GitContext, gitDir: string): Promise<void> => {
  if (!existsSync(join(gitDir, 'HEAD'))) {
    // An empty template keeps the user's `init.templateDir` hooks out of a repository they never see.
    await git(ctx, ['init', '--bare', '--quiet', '--template=', gitDir])
  }
}

/**
 * Opens (creating if needed) the bare repository at `gitDir` as the object store for snapshots of
 * `workTree`. It lives outside the project, so project content can't plant config or hooks in it.
 */
export const openObjectStore = async (
  gitDir: string,
  workTree: string,
  { env, onCommand }: Omit<GitContext, 'cwd'> = {},
): Promise<GitContext> => {
  await initBareRepository({ cwd: workTree, env, onCommand }, gitDir)
  await mkdir(join(gitDir, 'info'), { recursive: true })
  await writeFile(join(gitDir, 'info', 'exclude'), DEFAULT_EXCLUDED.map((pattern) => `${pattern}\n`).join(''))

  // GIT_DIR/GIT_WORK_TREE make git read the project's files but keep objects and refs in the store.
  // https://git-scm.com/docs/git#Documentation/git.txt-GITDIR
  return { cwd: workTree, env: { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: workTree }, onCommand }
}

// Git splits this variable on the path delimiter, but reads a double-quoted entry whole.
const toAlternateObjectDirectory = (dir: string) => (dir.includes(delimiter) ? JSON.stringify(dir) : dir)

// Snapshot commits go into the store so the clone stays untouched. Pushes use the clone's own objects,
// though: a pre-push hook that fetches must write there, or the clone's refs point at missing objects.
export const withObjectStore = async (
  ctx: GitContext,
  objectStore: string,
): Promise<{ commit: GitContext; read: GitContext }> => {
  const cloneObjects = resolve(ctx.cwd, await git(ctx, ['rev-parse', '--git-path', 'objects']))
  await initBareRepository(ctx, objectStore)
  const storeObjects = join(objectStore, 'objects')
  return {
    commit: {
      ...ctx,
      env: {
        ...ctx.env,
        GIT_OBJECT_DIRECTORY: storeObjects,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: toAlternateObjectDirectory(cloneObjects),
      },
    },
    read: { ...ctx, env: { ...ctx.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: toAlternateObjectDirectory(storeObjects) } },
  }
}

// `--git-path` follows `core.hooksPath`, as git does when it runs hooks.
export const hasPrePushHook = async (ctx: GitContext): Promise<boolean> =>
  existsSync(resolve(ctx.cwd, await git(ctx, ['rev-parse', '--git-path', 'hooks/pre-push'])))

/** Fetches `branch` from `remote` so it can be a parent, and returns its commit, or '' if it doesn't exist yet. */
export const fetchBranchHead = async (ctx: GitContext, remote: string, branch: string): Promise<string> => {
  const ref = `refs/heads/${branch}`
  const sha = (await git(ctx, ['ls-remote', remote, ref])).split(/\s+/)[0]
  if (sha) {
    await git(ctx, ['fetch', '--quiet', '--no-tags', '--depth=1', remote, `+${ref}:refs/netlify/base`])
  }
  return sha
}

/**
 * Commits the work tree's current contents through a throwaway index, so no index or ref the user
 * owns changes. Starting from `base`'s tree keeps tracked files that are now ignored, as `git commit -a` would.
 */
export const commitWorkTree = async (
  ctx: GitContext,
  { parent, base, message, identity }: { parent: string; base?: string; message: string; identity?: GitIdentity },
): Promise<string> => {
  const indexDir = await mkdtemp(join(tmpdir(), 'netlify-snapshot-'))
  const identityEnv: Record<string, string> = identity
    ? {
        GIT_AUTHOR_NAME: identity.name,
        GIT_AUTHOR_EMAIL: identity.email,
        GIT_COMMITTER_NAME: identity.name,
        GIT_COMMITTER_EMAIL: identity.email,
      }
    : {}
  // GIT_INDEX_FILE points git at the throwaway index instead of the work tree's own.
  // https://git-scm.com/docs/git#Documentation/git.txt-GITINDEXFILE
  const indexCtx = { ...ctx, env: { ...ctx.env, ...identityEnv, GIT_INDEX_FILE: join(indexDir, 'index') } }

  try {
    if (base) {
      await git(indexCtx, ['read-tree', base])
    }
    await git(indexCtx, ['add', '--all', '--', ':/', ...NEVER_COMMITTED_PATHSPECS])
    const tree = await git(indexCtx, ['write-tree'])
    return await git(indexCtx, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message])
  } finally {
    await rm(indexDir, { recursive: true, force: true })
  }
}

/** Returns whether the push moved `ref`, as opposed to finding it already up to date. */
export const pushCommit = async (ctx: GitContext, remote: string, source: string, ref: string): Promise<boolean> => {
  // `push.followTags` would otherwise also push the user's unpushed tags, e.g. starting a release.
  const { exitCode, stdout, stderr } = await run(ctx, [
    'push',
    '--porcelain',
    '--no-follow-tags',
    remote,
    `${source}:${ref}`,
  ])
  if (exitCode === 0) {
    return !stdout.split('\n').some((line) => line.startsWith('=\t') && line.includes(`:${ref}\t`))
  }
  if (/\[rejected\].*\((non-fast-forward|fetch first)\)/.test(`${stdout}\n${stderr}`)) {
    throw new NonFastForwardError(`${ref} on ${remote} has changed since it was fetched`)
  }
  throw new Error(`Failed to push to ${ref}: ${stderr.trimEnd() || stdout}`)
}

export const hasIdentity = async (ctx: GitContext): Promise<boolean> =>
  (await tryGit(ctx, ['var', 'GIT_AUTHOR_IDENT'])) !== ''

export const getDiffSummary = (ctx: GitContext, sha: string, parent: string): Promise<string> =>
  parent ? tryGit(ctx, ['diff', '--shortstat', parent, sha]) : Promise.resolve('')

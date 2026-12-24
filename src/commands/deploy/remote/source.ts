import { randomBytes } from 'node:crypto'

import semver from 'semver'

import {
  DEFAULT_PRODUCTION_BRANCH,
  getNetlifyGitRepoUrl,
  isNetlifyGitUrl,
  isSameRepository,
} from '../../../utils/netlify-git.js'
import type { SiteInfo } from '../../../utils/types.js'
import {
  commitWorkTree,
  fetchBranchHead,
  getCurrentBranch,
  getDiffSummary,
  getGitVersion,
  getHead,
  getRemotes,
  getUpstream,
  getRemoteBranches,
  getRemoteBranchesContaining,
  getWorkTreeStatus,
  hasIdentity,
  hasPrePushHook,
  NonFastForwardError,
  openObjectStore,
  pushCommit,
  withObjectStore,
  type GitCommandObserver,
  type GitContext,
  type GitIdentity,
  type Remote,
} from './git.js'

/**
 * - `snapshot`: a Netlify Git project deployed from a directory that isn't one of its clones. The
 *   working tree is committed in a separate object store and pushed. A project with no repository yet
 *   (`repoMissing`) is set up on Netlify Git first.
 * - `clone`: a Netlify Git project deployed from one of its clones. The user's commits are pushed.
 * - `external`: a project on a third-party git host, built from a commit the host already has.
 * - `forge`: a project on a third-party git host, deployed from a clone with source the host lacks. It's
 *   committed on top of HEAD without touching the clone, and pushed to a hidden ref on the host.
 */
export type RemoteSource =
  | { kind: 'snapshot'; repoUrl: string; productionBranch: string; repoMissing: boolean }
  | { kind: 'clone'; repoUrl: string; productionBranch: string; remoteName: string; head: string; clean: boolean }
  | { kind: 'external'; repoUrl: string; head: string; branch: string }
  | {
      kind: 'forge'
      repoUrl: string
      remoteName: string
      head: string
      branch: string
      clean: boolean
      /** How many untracked files the snapshot adds. */
      untracked: number
      prePushHook: boolean
    }

/** Netlify Git's webhook builds what's pushed to it; a push to a third-party host builds nothing. */
export const startsBuildOnPush = (source: RemoteSource): boolean =>
  source.kind === 'snapshot' || source.kind === 'clone'

export interface SourceCommit {
  sha: string
  branch?: string
  pushedRef?: string
  diffSummary?: string
  /** How many of the commit's files were untracked in the clone. */
  untracked?: number
}

export interface PrepareOptions {
  workingDir: string
  workTree: string
  /** Where snapshots are committed: outside the project, keyed by site. */
  objectStore: string
  production: boolean
  message: string
  env: Record<string, string>
  onCommand?: GitCommandObserver
  /** Called with the commit about to be pushed, before the push can start a build of it. */
  beforePush?: (sha: string) => Promise<void>
  getFallbackIdentity: () => Promise<GitIdentity>
}

/** A problem the user can fix, as opposed to an unexpected failure. */
export class RemoteBuildError extends Error {
  override readonly name = 'RemoteBuildError'
}

// 2.13 added `git branch --format`; 2.31 added `GIT_CONFIG_COUNT`, which carries the Netlify Git credentials.
const MIN_GIT_VERSION = '2.13'
const MIN_NETLIFY_GIT_VERSION = '2.31'

const describeGitProblem = (version: string, minimum: string): string | undefined => {
  if (!version) {
    return "--remote uses git, which isn't installed or isn't on your PATH. Install git, then deploy again."
  }
  if (semver.lt(version, `${minimum}.0`)) {
    return `--remote needs git ${minimum} or later, but you have ${version}. Update git, then deploy again.`
  }
  return undefined
}

const DRAFT_REF_PREFIX = 'refs/netlify/drafts/'
// Outside refs/heads, so pushing to a third-party host moves none of its branches.
const PRODUCTION_REF_PREFIX = 'refs/netlify/production/'

// Unique per deploy, so every push moves a ref and so starts a build, even for a commit pushed before.
const createUniqueRef = (prefix: string) => `${prefix}${randomBytes(8).toString('hex')}`

const pushesOnlyTo = ({ pushUrls }: Remote, ...repoUrls: string[]) =>
  pushUrls.every((url) => repoUrls.some((repoUrl) => isSameRepository(url, repoUrl)))

type CloneState =
  | { pushed: true; head: string; branch?: string }
  | { pushed: false; head: string; branch?: string; pushRemote: Remote; clean: boolean; untracked: number }

const inspectClone = async (ctx: GitContext, repoUrl: string): Promise<CloneState> => {
  const head = await getHead(ctx)
  if (!head) {
    throw new RemoteBuildError(
      `This directory isn't a clone of ${repoUrl}, which Netlify builds this project from. Run this from a clone of it.`,
    )
  }
  // Another remote having the commit doesn't mean the provider can build it.
  const remotes = (await getRemotes(ctx)).filter(({ url }) => isSameRepository(url, repoUrl))
  const providerRemotes = remotes.map(({ name }) => name)
  if (providerRemotes.length === 0) {
    throw new RemoteBuildError(
      `This repository has no remote for ${repoUrl}, which Netlify builds this project from. Run this from a clone of it, or add a remote for it.`,
    )
  }
  const { hasChanges, untracked } = await getWorkTreeStatus(ctx)
  const remoteOf = (ref: string) => providerRemotes.find((remote) => ref.startsWith(`${remote}/`))
  const onProvider = (refs: string[]) => refs.filter((ref) => remoteOf(ref) !== undefined)
  // Untracked files count as changes: a pushed commit without them isn't what the user sees.
  const clean = !hasChanges && untracked.length === 0
  const pushedTo = clean ? onProvider(await getRemoteBranchesContaining(ctx, head)) : []
  // Only a branch the user evidently pushed to, never a guess among other branches that happen to contain
  // the commit.
  const currentBranch = await getCurrentBranch(ctx)
  const candidates = [
    await getUpstream(ctx),
    ...(currentBranch ? providerRemotes.map((remote) => `${remote}/${currentBranch}`) : []),
  ]
  const attributable = pushedTo.length === 0 ? onProvider(await getRemoteBranches(ctx)) : pushedTo
  const ref = candidates.find((candidate) => attributable.includes(candidate))
  const branch = ref?.slice((remoteOf(ref) ?? '').length + 1)
  if (pushedTo.length !== 0) {
    return { pushed: true, head, branch }
  }
  const pushRemotes = remotes.filter((remote) => pushesOnlyTo(remote, repoUrl))
  const pushRemote = pushRemotes.find(({ name }) => name === 'origin') ?? pushRemotes.at(0)
  if (!pushRemote) {
    const { name, pushUrls } = remotes.find((remote) => remote.name === 'origin') ?? remotes[0]
    const elsewhere = pushUrls.find((url) => !isSameRepository(url, repoUrl)) ?? ''
    throw new RemoteBuildError(
      `Your "${name}" remote pushes to ${elsewhere}, not ${repoUrl}, which Netlify builds this project from. Push your changes to ${repoUrl} yourself, then deploy again.`,
    )
  }
  return { pushed: false, head, branch, pushRemote, clean, untracked: untracked.length }
}

export const resolveRemoteSource = async ({
  siteInfo,
  workingDir,
  onCommand,
  production = false,
}: {
  siteInfo: SiteInfo
  workingDir: string
  onCommand?: GitCommandObserver
  production?: boolean
}): Promise<RemoteSource> => {
  const settings = siteInfo.build_settings
  const repoUrl = getNetlifyGitRepoUrl({ accountSlug: siteInfo.account_slug, siteName: siteInfo.name })
  const ctx = { cwd: workingDir, onCommand }

  // A project with no repository has nothing for Netlify to build from, so `--remote` sets up Netlify Git for it.
  const onNetlifyGit = !settings?.repo_url || settings.provider === 'netlify-git' || isNetlifyGitUrl(settings.repo_url)
  const gitProblem = describeGitProblem(
    await getGitVersion(ctx),
    onNetlifyGit ? MIN_NETLIFY_GIT_VERSION : MIN_GIT_VERSION,
  )
  if (gitProblem) {
    throw new RemoteBuildError(gitProblem)
  }

  if (!settings?.repo_url) {
    return { kind: 'snapshot', repoUrl, productionBranch: DEFAULT_PRODUCTION_BRANCH, repoMissing: true }
  }
  const productionBranch = settings.repo_branch

  if (!onNetlifyGit) {
    const forgeUrl = settings.repo_url
    const clone = await inspectClone(ctx, forgeUrl)
    // Any commit can go to production: the build fetches it by SHA, not from the branch.
    const branch = production ? productionBranch : clone.branch
    if (clone.pushed) {
      if (!branch) {
        throw new RemoteBuildError(
          `Couldn't tell which branch to build ${clone.head.slice(0, 7)} as: it isn't on your checked-out branch's upstream or a branch of the same name on ${forgeUrl}. Check out the branch you pushed it to, then deploy again.`,
        )
      }
      return { kind: 'external', repoUrl: forgeUrl, head: clone.head, branch }
    }
    const { head, pushRemote, clean, untracked } = clone
    return {
      kind: 'forge',
      repoUrl: forgeUrl,
      remoteName: pushRemote.name,
      head,
      // The build fetches the commit by SHA, so `branch` only labels the draft: the production branch is
      // a fine base for changes on a branch the host doesn't have.
      branch: branch ?? productionBranch,
      clean,
      untracked,
      prePushHook: await hasPrePushHook(ctx),
    }
  }

  // Any other Netlify Git remote is another project's repository, which must never receive this deploy. A
  // remote that pushes elsewhere is left to snapshot mode, which pushes to the project's URL itself.
  const netlifyRemote = (await getRemotes(ctx)).find(
    (remote) =>
      (isSameRepository(remote.url, repoUrl) || isSameRepository(remote.url, settings.repo_url)) &&
      pushesOnlyTo(remote, repoUrl, settings.repo_url),
  )
  if (!netlifyRemote) {
    return { kind: 'snapshot', repoUrl, productionBranch, repoMissing: false }
  }
  // Checked here rather than when pushing, so they come before the production lock.
  const head = await getHead(ctx)
  if (!head) {
    throw new RemoteBuildError('This repository has no commits yet. Commit your changes before deploying.')
  }
  const { hasChanges, untracked } = await getWorkTreeStatus(ctx)
  const clean = !hasChanges && untracked.length === 0
  if (production && !clean) {
    throw new RemoteBuildError(
      'You have uncommitted changes. Commit them before deploying to production, or omit --prod to deploy a draft that includes them.',
    )
  }
  return { kind: 'clone', repoUrl, productionBranch, remoteName: netlifyRemote.name, head, clean }
}

const commitOnHead = async (
  ctx: GitContext,
  {
    head,
    clean,
    message,
    getFallbackIdentity,
  }: { head: string; clean: boolean; message: string; getFallbackIdentity: () => Promise<GitIdentity> },
): Promise<string> => {
  if (clean) {
    return head
  }
  const identity = (await hasIdentity(ctx)) ? undefined : await getFallbackIdentity()
  return commitWorkTree(ctx, { parent: head, base: head, message, identity })
}

const pushSnapshot = async (
  source: Extract<RemoteSource, { kind: 'snapshot' }>,
  { workTree, objectStore, production, message, env, onCommand, beforePush, getFallbackIdentity }: PrepareOptions,
): Promise<SourceCommit> => {
  const ctx = await openObjectStore(objectStore, workTree, { env, onCommand })
  const identity = (await hasIdentity(ctx)) ? undefined : await getFallbackIdentity()
  const ref = production ? `refs/heads/${source.productionBranch}` : createUniqueRef(DRAFT_REF_PREFIX)

  const parent = await fetchBranchHead(ctx, source.repoUrl, source.productionBranch)
  const sha = await commitWorkTree(ctx, { parent, message, identity })
  await beforePush?.(sha)
  try {
    await pushCommit(ctx, source.repoUrl, sha, ref)
  } catch (error) {
    // Retrying would commit this directory over whatever landed in the meantime without anyone seeing it.
    if (error instanceof NonFastForwardError) {
      throw new RemoteBuildError(
        `${source.productionBranch} on ${source.repoUrl} changed while your project was being pushed. Deploy again.`,
      )
    }
    throw error
  }
  return { sha, pushedRef: ref, diffSummary: await getDiffSummary(ctx, sha, parent) }
}

const pushFromClone = async (
  source: Extract<RemoteSource, { kind: 'clone' }>,
  { workingDir, production, message, env, onCommand, beforePush, getFallbackIdentity }: PrepareOptions,
): Promise<SourceCommit> => {
  const ctx: GitContext = { cwd: workingDir, env, onCommand }
  const { head, clean } = source

  if (production) {
    const ref = `refs/heads/${source.productionBranch}`
    await beforePush?.(head)
    let updated: boolean
    try {
      updated = await pushCommit(ctx, source.remoteName, head, ref)
    } catch (error) {
      if (error instanceof NonFastForwardError) {
        throw new RemoteBuildError(
          `${source.productionBranch} on ${source.repoUrl} has commits you don't have locally. Pull them, then deploy again.`,
        )
      }
      throw error
    }
    if (!updated) {
      throw new RemoteBuildError(
        `${source.productionBranch} on ${source.repoUrl} is already at ${head.slice(0, 7)}, so there's nothing new to deploy.`,
      )
    }
    return { sha: head, pushedRef: ref }
  }

  const sha = await commitOnHead(ctx, { head, clean, message, getFallbackIdentity })
  const ref = createUniqueRef(DRAFT_REF_PREFIX)
  await beforePush?.(sha)
  await pushCommit(ctx, source.remoteName, sha, ref)
  return { sha, pushedRef: ref }
}

const pushToHost = async (
  source: Extract<RemoteSource, { kind: 'forge' }>,
  { workingDir, objectStore, production, message, onCommand, getFallbackIdentity }: PrepareOptions,
): Promise<SourceCommit> => {
  // Under a spinner, git asking for credentials would look like a hang.
  const cloneCtx: GitContext = { cwd: workingDir, env: { GIT_TERMINAL_PROMPT: '0' }, onCommand }
  const { head, clean } = source
  const store = clean ? undefined : await withObjectStore(cloneCtx, objectStore)
  const sha = await commitOnHead(store?.commit ?? cloneCtx, { head, clean, message, getFallbackIdentity })
  const pushCtx = store?.read ?? cloneCtx
  const ref = createUniqueRef(production ? PRODUCTION_REF_PREFIX : DRAFT_REF_PREFIX)
  try {
    // By remote name, so the clone's URL rewrites, credentials and hooks apply.
    await pushCommit(pushCtx, source.remoteName, sha, ref)
  } catch (error) {
    throw new RemoteBuildError(
      `Couldn't push to ${source.repoUrl} through your "${source.remoteName}" remote. ${(error as Error).message}`,
    )
  }
  return {
    sha,
    branch: source.branch,
    pushedRef: ref,
    diffSummary: clean ? undefined : await getDiffSummary(pushCtx, sha, head),
    untracked: source.untracked,
  }
}

export const prepareSourceCommit = (source: RemoteSource, options: PrepareOptions): Promise<SourceCommit> => {
  switch (source.kind) {
    case 'snapshot':
      return pushSnapshot(source, options)
    case 'clone':
      return pushFromClone(source, options)
    case 'external':
      return Promise.resolve({ sha: source.head, branch: source.branch })
    case 'forge':
      return pushToHost(source, options)
  }
}

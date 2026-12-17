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
  getRemoteBranchesContaining,
  getWorkTreeStatus,
  hasIdentity,
  NonFastForwardError,
  openObjectStore,
  pushCommit,
  type GitCommandObserver,
  type GitContext,
  type GitIdentity,
} from './git.js'

/**
 * - `snapshot`: a Netlify Git project deployed from a directory that isn't one of its clones. The
 *   working tree is committed in a separate object store and pushed. A project with no repository yet
 *   (`repoMissing`) is set up on Netlify Git first.
 * - `clone`: a Netlify Git project deployed from one of its clones. The user's commits are pushed.
 * - `external`: a project on a third-party git host, built from a commit the host already has.
 */
export type RemoteSource =
  | { kind: 'snapshot'; repoUrl: string; productionBranch: string; repoMissing: boolean }
  | { kind: 'clone'; repoUrl: string; productionBranch: string; remoteName: string; head: string; clean: boolean }
  | { kind: 'external'; repoUrl: string; head: string; branch: string; untracked: string[] }

export interface SourceCommit {
  sha: string
  branch?: string
  /** The Netlify Git ref the commit was pushed to, whose webhook starts the build. */
  pushedRef?: string
  diffSummary?: string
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

// Unique per deploy, so every push moves a ref and so starts a build, even for a commit pushed before.
const createDraftRef = () => `refs/netlify/drafts/${randomBytes(8).toString('hex')}`

type CloneState =
  | { pushed: true; head: string; branch?: string; untracked: string[] }
  | { pushed: false; reason: string }

const inspectClone = async (ctx: GitContext, repoUrl: string, productionBranch: string): Promise<CloneState> => {
  const head = await getHead(ctx)
  if (!head) {
    return {
      pushed: false,
      reason: `This directory isn't a clone of ${repoUrl}, which Netlify builds this project from. Run this from a clone of it.`,
    }
  }
  // Another remote having the commit doesn't mean the provider can build it.
  const providerRemotes = (await getRemotes(ctx))
    .filter(({ url }) => isSameRepository(url, repoUrl))
    .map(({ name }) => name)
  if (providerRemotes.length === 0) {
    return {
      pushed: false,
      reason: `This repository has no remote for ${repoUrl}, which Netlify builds this project from. Run this from a clone of it, or add a remote for it.`,
    }
  }
  const { hasChanges, untracked } = await getWorkTreeStatus(ctx)
  if (hasChanges) {
    return {
      pushed: false,
      reason: `You have uncommitted changes. Netlify builds this project from ${repoUrl}, so commit them and push them to ${productionBranch} or another branch, then deploy again.`,
    }
  }
  const remoteOf = (ref: string) => providerRemotes.find((remote) => ref.startsWith(`${remote}/`))
  const pushedTo = (await getRemoteBranchesContaining(ctx, head)).filter((ref) => remoteOf(ref) !== undefined)
  if (pushedTo.length === 0) {
    return {
      pushed: false,
      reason: `Your checked-out commit isn't on ${repoUrl} as of your last fetch. Push it to ${productionBranch} or another branch (or fetch, if you already pushed it), then deploy again.`,
    }
  }
  // Only a branch the user evidently pushed this commit to, never a guess among other branches that
  // happen to contain it.
  const currentBranch = await getCurrentBranch(ctx)
  const candidates = [
    await getUpstream(ctx),
    ...(currentBranch ? providerRemotes.map((remote) => `${remote}/${currentBranch}`) : []),
  ]
  const ref = candidates.find((candidate) => pushedTo.includes(candidate))
  return { pushed: true, head, branch: ref?.slice((remoteOf(ref) ?? '').length + 1), untracked }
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
    const clone = await inspectClone(ctx, forgeUrl, productionBranch)
    if (clone.pushed) {
      // Any pushed commit can go to production: the build fetches it by SHA, not from the branch.
      const branch = production ? productionBranch : clone.branch
      if (!branch) {
        throw new RemoteBuildError(
          `Couldn't tell which branch to build ${clone.head.slice(0, 7)} as: it isn't on your checked-out branch's upstream or a branch of the same name on ${forgeUrl}. Check out the branch you pushed it to, then deploy again.`,
        )
      }
      return { kind: 'external', repoUrl: forgeUrl, head: clone.head, branch, untracked: clone.untracked }
    }
    throw new RemoteBuildError(clone.reason)
  }

  // Any other Netlify Git remote is another project's repository, which must never receive this deploy.
  const netlifyRemote = (await getRemotes(ctx)).find(
    ({ url }) => isSameRepository(url, repoUrl) || isSameRepository(url, settings.repo_url),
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

const pushSnapshot = async (
  source: Extract<RemoteSource, { kind: 'snapshot' }>,
  { workTree, objectStore, production, message, env, onCommand, beforePush, getFallbackIdentity }: PrepareOptions,
): Promise<SourceCommit> => {
  const ctx = await openObjectStore(objectStore, workTree, { env, onCommand })
  const identity = (await hasIdentity(ctx)) ? undefined : await getFallbackIdentity()
  const ref = production ? `refs/heads/${source.productionBranch}` : createDraftRef()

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

  const identity = clean || (await hasIdentity(ctx)) ? undefined : await getFallbackIdentity()
  const sha = clean ? head : await commitWorkTree(ctx, { parent: head, base: head, message, identity })
  const ref = createDraftRef()
  await beforePush?.(sha)
  await pushCommit(ctx, source.remoteName, sha, ref)
  return { sha, pushedRef: ref }
}

export const prepareSourceCommit = (source: RemoteSource, options: PrepareOptions): Promise<SourceCommit> => {
  switch (source.kind) {
    case 'snapshot':
      return pushSnapshot(source, options)
    case 'clone':
      return pushFromClone(source, options)
    case 'external':
      return Promise.resolve({ sha: source.head, branch: source.branch })
  }
}

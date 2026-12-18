import type { NetlifyAPI } from '@netlify/api'
import { TimeoutError } from 'p-wait-for'
import terminalLink from 'terminal-link'

import { getPathInCache } from '../../lib/settings.js'
import { startSpinner } from '../../lib/spinner.js'
import { chalk, exit, log, logAndThrowError, NETLIFYDEVLOG, warn } from '../../utils/command-helpers.js'
import { DEFAULT_DEPLOY_TIMEOUT } from '../../utils/deploy/constants.js'
import { getDeploySource } from '../../utils/deploy/deploy-source.js'
import { getDeployUrls, type DeployUrls } from '../../utils/deploy/deploy-urls.js'
import type { GitCommandObserver, GitIdentity } from './remote/git.js'
import {
  prepareSourceCommit,
  RemoteBuildError,
  resolveRemoteSource,
  startsBuildOnPush,
  type RemoteSource,
  type SourceCommit,
} from './remote/source.js'
import { followDeploy, listBuildsForCommit, waitForBuildForCommit, type Build } from './remote/follow.js'
import { DeployStateError } from '../../utils/deploy/util.js'
import { getNetlifyGitAuthEnv, linkNetlifyGit } from '../../utils/netlify-git.js'
import { promptConfirm } from '../../utils/prompts/index.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import type { SiteInfo } from '../../utils/types.js'
import type { DeployOptionValues } from './option_values.js'

// FIXME(@netlify/api): the `createSiteBuild` response type makes `id` and `deploy_id` optional
type CreatedBuild = Awaited<ReturnType<NetlifyAPI['createSiteBuild']>> & { id: string; deploy_id: string }

const DEFAULT_COMMIT_MESSAGE = 'Deploy from Netlify CLI'

// A push to Netlify Git starts a build through its webhook within seconds, so a longer wait means none is coming.
const BUILD_START_TIMEOUT_MS = 60_000

// Colors the counts of git's `--shortstat` output like `git diff --stat` does.
const colorizeDiffSummary = (summary: string): string =>
  summary
    .replace(/\d+ insertions?\(\+\)/, (match) => chalk.green(match))
    .replace(/\d+ deletions?\(-\)/, (match) => chalk.red(match))
    .trim()

const describeChanges = ({ diffSummary, untracked }: SourceCommit): string => {
  const untrackedFiles = untracked ? `${String(untracked)} untracked ${untracked === 1 ? 'file' : 'files'}` : ''
  return [diffSummary && colorizeDiffSummary(diffSummary), untrackedFiles].filter(Boolean).join(', ')
}

export interface RemoteDeployResults extends DeployUrls {
  siteId: string
  siteName: string
  deployId: string
  commitSha: string
}

const describeSource = (source: RemoteSource, production: boolean): string => {
  if (source.kind === 'external') {
    return `Checking your commit is on ${source.repoUrl}`
  }
  if (source.kind === 'forge') {
    const pushing = `your changes to ${source.repoUrl} for ${production ? 'production' : 'a draft'}`
    // A hook can take a while (e.g. running tests), and its output isn't shown.
    return source.prePushHook ? `Running your pre-push hook and pushing ${pushing}` : `Pushing ${pushing}`
  }
  const what = source.kind === 'snapshot' ? 'your project' : 'your commits'
  return `Pushing ${what} to ${source.repoUrl} for ${production ? source.productionBranch : 'a draft'}`
}

type DebugLog = (message: string) => void

const describeMode = (source: RemoteSource, workTree: string): string => {
  switch (source.kind) {
    case 'snapshot':
      return `snapshot of ${workTree}, pushed to ${source.repoUrl}`
    case 'clone':
      return `clone, pushed to its "${source.remoteName}" remote`
    case 'external':
      return `external (${source.repoUrl}), nothing is pushed`
    case 'forge':
      return `clone of ${source.repoUrl}, pushed to a hidden ref through its "${source.remoteName}" remote`
  }
}

const getFallbackIdentity = async (api: NetlifyAPI): Promise<GitIdentity> => {
  const { full_name: fullName, email } = await api.getCurrentUser()
  const fallbackEmail = email?.trim() ? email : 'cli@netlify.com'
  return { name: fullName?.trim() ? fullName : fallbackEmail, email: fallbackEmail }
}

// `public_repo` is what the host reported when the repository was linked or last pushed to. It's false
// for self-hosted hosts, whose visibility Netlify doesn't know.
const confirmPushToPublicRepo = async (
  repoUrl: string,
  { interactive, spinner }: { interactive: boolean; spinner?: ReturnType<typeof startSpinner> },
): Promise<void> => {
  const warning = `Your repository ${repoUrl} is public. Deploying your uncommitted changes or unpushed commits pushes them to it, where anyone can read them.`
  if (!interactive) {
    throw new RemoteBuildError(
      `${warning} Pass --yes or run this command in an interactive terminal to confirm, or commit and push your changes yourself, then deploy again.`,
    )
  }
  if (spinner) {
    spinner.warn({ text: warning })
  } else {
    warn(warning)
  }
  if (!(await promptConfirm({ message: `Push them to ${repoUrl}?`, initialValue: false }))) {
    exit(0)
  }
  spinner?.start()
}

const logGitCommand =
  (debugLog: DebugLog): GitCommandObserver =>
  ({ args, cwd, exitCode, stderr }) => {
    debugLog(`git ${args.join(' ')} (in ${cwd}) exited ${String(exitCode)}`)
    if (exitCode !== 0 && stderr) {
      debugLog(stderr)
    }
  }

export const remoteDeploy = async ({
  api,
  workingDir,
  repositoryRoot,
  options,
  siteData,
  deployToProduction,
  prepareProductionDeploy,
}: {
  api: NetlifyAPI
  workingDir: string
  repositoryRoot: string
  options: DeployOptionValues
  siteData: SiteInfo
  deployToProduction: boolean
  prepareProductionDeploy: () => Promise<void>
}): Promise<RemoteDeployResults> => {
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- FIXME: `??` would be equivalent, as `--json` is never `false`
  const quiet = Boolean(options.json || options.silent)
  const siteId = siteData.id
  const timeoutMs = options.timeout ? options.timeout * 1000 : DEFAULT_DEPLOY_TIMEOUT
  const debugLog: DebugLog | undefined = options.debug
    ? (message) => {
        log(`${NETLIFYDEVLOG} ${chalk.dim(message)}`)
      }
    : undefined
  const onCommand = debugLog && logGitCommand(debugLog)

  let source: RemoteSource
  let commit: SourceCommit
  // A pushed commit can already have builds, e.g. a draft of a commit that's also in production.
  let knownBuildIds: ReadonlySet<string> = new Set()
  // Debug output would interleave with the spinner's redraws.
  const spinner = debugLog ? undefined : startSpinner({ text: 'Preparing your source for a remote build' })
  try {
    const { provider, repo_url: repoUrl, repo_branch: productionBranch } = siteData.build_settings ?? {}
    debugLog?.(
      `Project repository: ${repoUrl ?? '(none)'} (${provider ?? 'no provider'}), production branch ${productionBranch ?? '(none)'}`,
    )
    source = await resolveRemoteSource({
      siteInfo: siteData,
      workingDir,
      onCommand,
      production: deployToProduction,
    })
    debugLog?.(`Mode: ${describeMode(source, repositoryRoot)}`)
    if (source.kind === 'forge' && siteData.build_settings?.public_repo && !options.yes) {
      await confirmPushToPublicRepo(source.repoUrl, { interactive: !quiet && isInteractive(), spinner })
    }
    // A push to Netlify Git's production branch publishes, and a hidden production ref exists only to be
    // published, so the production lock comes first.
    if (deployToProduction && source.kind !== 'external') {
      spinner?.stop()
      await prepareProductionDeploy()
      spinner?.start()
    }
    if (source.kind === 'snapshot' && source.repoMissing) {
      const provisioning = '`--remote` requires a Git repository. Provisioning one on Netlify...'
      if (spinner) {
        spinner.update({ text: provisioning })
      } else {
        debugLog?.(provisioning)
      }
      try {
        source = { ...source, productionBranch: await linkNetlifyGit(api, siteId), repoMissing: false }
      } catch (error) {
        throw new RemoteBuildError((error as Error).message)
      }
      const provisioned = 'Provisioned a Git repository on Netlify'
      if (spinner) {
        spinner.success({ text: provisioned })
        spinner.start()
      } else {
        debugLog?.(provisioned)
      }
    }
    spinner?.update({ text: describeSource(source, deployToProduction) })
    commit = await prepareSourceCommit(source, {
      workingDir,
      workTree: repositoryRoot,
      // Outside the project, so a cloned or templated project can't plant config or hooks in it.
      objectStore: getPathInCache(['remote-deploy', `${siteId}.git`]),
      production: deployToProduction,
      message: options.message ?? DEFAULT_COMMIT_MESSAGE,
      env: getNetlifyGitAuthEnv(api.accessToken ?? ''),
      onCommand,
      beforePush: async (sha) => {
        knownBuildIds = new Set((await listBuildsForCommit(api, siteId, sha)).map(({ id }) => id))
      },
      getFallbackIdentity: () => getFallbackIdentity(api),
    })
  } catch (error) {
    spinner?.error()
    if (error instanceof RemoteBuildError) {
      return logAndThrowError(error.message)
    }
    throw error
  }
  const shortSha = commit.sha.slice(0, 7)
  if (commit.pushedRef) {
    debugLog?.(`Pushed ${commit.sha} to ${commit.pushedRef}`)
  }
  const foundText = commit.pushedRef
    ? `Pushed ${shortSha} to ${source.repoUrl}`
    : `Found ${shortSha} on ${source.repoUrl}`
  if (spinner) {
    spinner.success({ text: foundText })
  } else {
    log(`${chalk.green('✔')} ${foundText}`)
  }
  const changes = describeChanges(commit)
  if (commit.pushedRef && changes) {
    log(`  ${changes}`)
  }

  let build: CreatedBuild | Build | undefined
  const webhookRef = startsBuildOnPush(source) ? commit.pushedRef : undefined
  if (webhookRef) {
    debugLog?.(`Waiting for Netlify Git to start a build of ${commit.sha} from ${webhookRef}`)
    const pushed = `Pushed ${commit.sha} to ${webhookRef}, but`
    try {
      build = await waitForBuildForCommit(api, {
        siteId,
        sha: commit.sha,
        knownBuildIds,
        timeoutMs: BUILD_START_TIMEOUT_MS,
      })
    } catch (error) {
      return logAndThrowError(
        `${pushed} couldn't check for its build: ${(error as Error).message}. See ${siteData.admin_url}/deploys`,
      )
    }
    if (!build) {
      return logAndThrowError(
        `${pushed} Netlify didn't start a build for it. Builds may be stopped for this project, or the commit message may contain [skip ci]. See ${siteData.admin_url}/deploys`,
      )
    }
  } else {
    // After the checks above, so we never unlock production and then bail.
    if (deployToProduction && source.kind === 'external') {
      await prepareProductionDeploy()
    }

    debugLog?.(
      `Requesting a ${deployToProduction ? 'production' : 'draft'} build of ${commit.sha} on branch ${commit.branch ?? '(none)'}`,
    )
    try {
      build = (await api.createSiteBuild({
        siteId,
        branch: commit.branch,
        title: options.message,
        // @ts-expect-error FIXME(@netlify/api): `createSiteBuild` doesn't declare `commit_sha`, `draft` or `deploy_source`; the client drops undeclared query params, so they go in the body
        body: { commit_sha: commit.sha, draft: !deployToProduction, deploy_source: getDeploySource() },
      })) as CreatedBuild
    } catch (error) {
      const { json, message } = error as { json?: { message?: string; error?: string }; message: string }
      return logAndThrowError(`Couldn't start a build of ${commit.sha}: ${json?.message ?? json?.error ?? message}`)
    }
  }

  debugLog?.(`Build ${build.id}, deploy ${build.deploy_id}`)
  const { logsUrl } = getDeployUrls({ id: build.deploy_id, admin_url: siteData.admin_url }, { deployToProduction })
  log(`${NETLIFYDEVLOG} Building ${shortSha} on Netlify (${terminalLink('↗ View deploy logs', logsUrl)})`)
  log('')

  try {
    const deploy = await followDeploy(api, {
      siteId,
      deployId: build.deploy_id,
      timeoutMs,
      onLogLine: quiet
        ? undefined
        : (line) => {
            log(`${chalk.dim('│')} ${line.trimEnd()}`)
          },
    })
    return {
      siteId,
      siteName: siteData.name,
      deployId: build.deploy_id,
      commitSha: commit.sha,
      ...getDeployUrls(deploy, { deployToProduction }),
    }
  } catch (error) {
    if (error instanceof DeployStateError) {
      return logAndThrowError(`Deploy failed: ${error.message}\n\nDeploy logs: ${logsUrl}`)
    }
    if (error instanceof TimeoutError) {
      return logAndThrowError(
        `Timed out after ${String(timeoutMs / 1000)} seconds waiting for the deploy to finish. It may still be running on Netlify; to wait longer, pass a larger --timeout.\n\nDeploy logs: ${logsUrl}`,
      )
    }
    return logAndThrowError(
      `${(error as Error).message}\n\nThe build may still be running on Netlify. Deploy logs: ${logsUrl}`,
    )
  }
}

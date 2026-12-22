import { resolve } from 'path'

import { LocalState } from '@netlify/dev-utils'
import { input } from '@inquirer/prompts'

import { normalizeRepoUrl } from '../../utils/normalize-repo-url.js'
import { chalk, logAndThrowError, log, getToken, netlifyCommand, type APIError } from '../../utils/command-helpers.js'
import { runGit } from '../../utils/run-git.js'
import execa from '../../utils/execa.js'
import type BaseCommand from '../base-command.js'
import { getNetlifyGitRepoUrl, isNetlifyGitUrl, getNetlifyGitHost } from '../../utils/netlify-git.js'
import { link } from '../link/link.js'
import type { CloneOptionValues } from './option_values.js'
import { startSpinner } from '../../lib/spinner.js'
import type { SiteInfo } from '../../utils/types.js'

const getTargetDir = async (defaultDir: string): Promise<string> => {
  return await input({
    message: 'Where should we clone the repository?',
    default: defaultDir,
  })
}

const cloneRepo = async (repoUrl: string, targetDir: string, debug: boolean): Promise<void> => {
  try {
    await runGit(['clone', repoUrl, targetDir], !debug)
  } catch (error) {
    throw new Error(`Failed to clone repository: ${error instanceof Error ? error.message : (error?.toString() ?? '')}`)
  }
}

// Under `npx`/`pnpx`/`npm exec`, `process.argv[1]` points into a temp cache dir that
// gets cleaned up, so a git credential helper pinned to that path breaks after the
// fact. Fall back to the resolved invocation (e.g. `npx netlify`) in that case.
export const getCredentialHelper = (): string => {
  const cliCommand = netlifyCommand()
  const invocation = cliCommand === 'netlify' ? `'${process.execPath}' '${resolve(process.argv[1])}'` : cliCommand
  return `!${invocation} git-credential`
}

const configureGitAuth = async (repoDir: string): Promise<void> => {
  await execa('git', ['config', `credential.https://${getNetlifyGitHost()}.helper`, ''], { cwd: repoDir })
  await execa('git', ['config', '--add', `credential.https://${getNetlifyGitHost()}.helper`, getCredentialHelper()], {
    cwd: repoDir,
  })
  await execa('git', ['config', 'http.postBuffer', '524288000'], { cwd: repoDir })
}

const cloneFromNetlifyGit = async (repoUrl: string, targetDir: string, debug: boolean): Promise<void> => {
  try {
    await execa(
      'git',
      [
        '-c',
        `credential.https://${getNetlifyGitHost()}.helper=`,
        '-c',
        `credential.https://${getNetlifyGitHost()}.helper=${getCredentialHelper()}`,
        'clone',
        repoUrl,
        targetDir,
      ],
      {
        ...(debug ? { stdio: 'inherit' } : {}),
      },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Failed to clone repository: ${message}`)
  }
}

const refExists = async (repoDir: string, fullRef: string): Promise<boolean> => {
  try {
    await execa('git', ['show-ref', '--verify', '--quiet', fullRef], { cwd: repoDir })
    return true
  } catch {
    return false
  }
}

const resolveCommit = async (repoDir: string, sha: string): Promise<string | null> => {
  try {
    const { stdout } = await execa('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd: repoDir })
    return stdout.trim()
  } catch {
    return null
  }
}

const findCommit = async (repoDir: string, ref: string, debug: boolean): Promise<string | null> => {
  // Anything else would let `rev-parse` accept expressions such as `HEAD` or `@{-1}`.
  if (!/^[\da-f]{4,64}$/i.test(ref)) return null

  const localCommit = await resolveCommit(repoDir, ref)
  if (localCommit || ref.length !== 40) return localCommit

  try {
    await execa('git', ['fetch', 'origin', ref], { cwd: repoDir, ...(debug ? { stdio: 'inherit' } : {}) })
  } catch {
    // Servers may refuse to serve a commit by SHA, which is no different from not having it.
    return null
  }
  return await resolveCommit(repoDir, ref)
}

export const checkOutRef = async (
  repoDir: string,
  ref: string,
  { debug = false }: { debug?: boolean } = {},
): Promise<string> => {
  const runCheckout = async (args: string[]): Promise<void> => {
    try {
      await execa('git', [...(debug ? [] : ['-c', 'advice.detachedHead=false']), 'checkout', ...args, '--'], {
        cwd: repoDir,
        ...(debug ? { stdio: 'inherit' } : {}),
      })
    } catch (error) {
      throw new Error(`Failed to check out "${ref}": ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // `origin/HEAD` is an alias for the default branch, not a branch named `HEAD`.
  if (ref !== 'HEAD' && (await refExists(repoDir, `refs/remotes/origin/${ref}`))) {
    // A plain `git checkout <ref>` would prefer a tag of the same name.
    await runCheckout(['-B', ref, '--track', `refs/remotes/origin/${ref}`])
    return `branch ${chalk.cyan(ref)}`
  }

  if (await refExists(repoDir, `refs/tags/${ref}`)) {
    await runCheckout(['--detach', `refs/tags/${ref}`])
    return `tag ${chalk.cyan(ref)}`
  }

  const commit = await findCommit(repoDir, ref, debug)
  if (commit) {
    await runCheckout(['--detach', commit])
    return `commit ${chalk.cyan(ref)}`
  }

  throw new Error(`Could not find a branch, tag or commit named "${ref}"`)
}

const checkOutRequestedRef = async ({ ref, debug }: CloneOptionValues, targetDir: string): Promise<void> => {
  if (ref === undefined) return

  const spinner = startSpinner({ text: `Checking out ${chalk.cyan(ref)}` })
  try {
    const description = await checkOutRef(targetDir, ref, { debug })
    spinner.success(`Checked out ${description}`)
  } catch (error) {
    spinner.error()
    const message = error instanceof Error ? error.message : String(error)
    return logAndThrowError(`${message}\nThe repository was cloned to ${targetDir} on its default branch.`)
  }
}

const parseNetlifySiteInput = (input: string): { isNetlifySite: true; siteName: string } | { isNetlifySite: false } => {
  const netlifyAppUrlRegex = /^https?:\/\/([^.]+)\.netlify\.app\/?$/
  const netlifyAppUrlMatch = netlifyAppUrlRegex.exec(input)
  if (netlifyAppUrlMatch) {
    return { isNetlifySite: true, siteName: netlifyAppUrlMatch[1] }
  }

  const appNetlifyUrlRegex = /^https?:\/\/app\.netlify\.com\/(?:sites|projects)\/([^/]+)\/?/
  const appNetlifyUrlMatch = appNetlifyUrlRegex.exec(input)
  if (appNetlifyUrlMatch) {
    return { isNetlifySite: true, siteName: appNetlifyUrlMatch[1] }
  }

  if (!input.includes('/') && !input.includes(':') && !input.includes('.')) {
    return { isNetlifySite: true, siteName: input }
  }

  return { isNetlifySite: false }
}

// FIXME(serhalp): This suffers from the same egregious performance problem as `link`/`init`.
// We should fix it rather than keep spreading it.
const lookupSiteByName = async (api: BaseCommand['netlify']['api'], siteName: string): Promise<SiteInfo | null> => {
  try {
    const sites = await api.listSites({ name: siteName, filter: 'all' })
    const site = sites.find((s) => s.name === siteName)
    // FIXME(@netlify/api): site responses have all-optional fields, unlike `SiteInfo`
    return site ? (site as SiteInfo) : null
  } catch (error) {
    if ((error as APIError).status === 404) {
      return null
    }
    throw error
  }
}

export const finalizeClone = async (
  options: CloneOptionValues,
  command: BaseCommand,
  workingDir: string,
  linkOverrides: { id?: string; name?: string; gitRemoteUrl?: string },
): Promise<void> => {
  // `workingDir` may be relative (e.g. a user-entered target dir), and must be resolved
  // against the *current* cwd before it changes below, not after.
  const absoluteWorkingDir = resolve(workingDir)
  command.workingDir = absoluteWorkingDir
  // TODO(serhalp): This shouldn't be necessary but `getPathInProject` does not take
  // `command.workingDir` into account. Carefully fix this and remove this line.
  process.chdir(absoluteWorkingDir)

  // `command.netlify.repositoryRoot`/`state` were resolved from the pre-clone working
  // directory before this command's action ran, so `link()` below would otherwise read
  // and write against the original directory instead of the freshly cloned one.
  command.netlify.repositoryRoot = absoluteWorkingDir
  command.netlify.state = new LocalState(absoluteWorkingDir)

  const { id, name, ref, ...globalOptions } = options
  await link({ ...globalOptions, ...linkOverrides }, command)
}

const logCloneSuccess = (
  targetDir: string,
  { credentialsConfigured = false, devCommand }: { credentialsConfigured?: boolean; devCommand?: string } = {},
): void => {
  log()
  log(chalk.green('✔ Your project is ready to go!'))
  log(`→ Next, enter your project directory using ${chalk.cyanBright(`cd ${targetDir}`)}`)
  log()
  log(`→ You can now run other ${chalk.cyanBright('netlify')} CLI commands in this directory`)
  if (credentialsConfigured) {
    log(`Git is configured to use your Netlify credentials for this repository.`)
  }
  log(`→ To build and deploy your project: ${chalk.cyanBright('netlify deploy')}`)
  if (devCommand) {
    log(`→ To run your dev server: ${chalk.cyanBright(devCommand)}`)
  }
  log(`→ To see all available commands: ${chalk.cyanBright('netlify help')}`)
  log()
}

const cloneFromNetlifyGitService = async (
  options: CloneOptionValues,
  command: BaseCommand,
  args: { repo: string; targetDir?: string },
  siteInfo: SiteInfo,
): Promise<void> => {
  const [token] = await getToken()
  if (!token) {
    return logAndThrowError(
      `No authentication token found. Run ${chalk.cyanBright('netlify login')} to authenticate first.`,
    )
  }

  const accountSlug = siteInfo.account_slug
  const siteSlug = siteInfo.name

  if (!accountSlug || !siteSlug) {
    return logAndThrowError('Could not determine account or site slug from the site.')
  }

  const repoUrl = getNetlifyGitRepoUrl({ accountSlug, siteName: siteSlug })
  const targetDir = args.targetDir ?? (await getTargetDir(`./${siteSlug}`))
  const resolvedTargetDir = resolve(targetDir)

  log(`Remote: ${chalk.dim(repoUrl)}`)

  const cloneSpinner = startSpinner({ text: `Cloning repository to ${chalk.cyan(targetDir)}` })

  try {
    await cloneFromNetlifyGit(repoUrl, resolvedTargetDir, options.debug ?? false)
  } catch (error) {
    cloneSpinner.error()
    return logAndThrowError(error)
  }

  cloneSpinner.success(`Cloned repository to ${chalk.cyan(targetDir)}`)

  const configSpinner = startSpinner({ text: 'Configuring git credentials' })

  try {
    await configureGitAuth(resolvedTargetDir)
  } catch (error) {
    configSpinner.error()
    return logAndThrowError(error)
  }

  configSpinner.success('Configured git credentials')

  await checkOutRequestedRef(options, targetDir)

  await finalizeClone(options, command, resolvedTargetDir, { id: siteInfo.id })
  logCloneSuccess(targetDir, { credentialsConfigured: true })
}

const isInsideGitRepo = async (): Promise<boolean> => {
  try {
    await execa('git', ['rev-parse', '--is-inside-work-tree'])
    return true
  } catch {
    return false
  }
}

export const clone = async (
  options: CloneOptionValues,
  command: BaseCommand,
  args: { repo: string; targetDir?: string },
) => {
  await command.authenticate()

  const { api, site } = command.netlify

  if (site.id) {
    return logAndThrowError(
      `This directory is already linked to a Netlify project. Run ${chalk.cyanBright('netlify clone')} from outside any existing linked project directory.`,
    )
  }

  if (await isInsideGitRepo()) {
    return logAndThrowError(
      `This directory is already inside a git repository. Run ${chalk.cyanBright('netlify clone')} from outside any existing git repository.`,
    )
  }

  const parsedInput = parseNetlifySiteInput(args.repo)

  if (parsedInput.isNetlifySite) {
    const siteSpinner = startSpinner({ text: `Looking up site ${chalk.cyan(parsedInput.siteName)}...` })

    const siteInfo = await lookupSiteByName(api, parsedInput.siteName)

    if (!siteInfo) {
      siteSpinner.error()
      return logAndThrowError(`Could not find a Netlify site named "${parsedInput.siteName}"`)
    }

    siteSpinner.success(`Found site ${chalk.cyan(siteInfo.name)}`)

    const connectedRepoUrl = siteInfo.build_settings?.repo_url

    if (connectedRepoUrl && isNetlifyGitUrl(connectedRepoUrl)) {
      log(`Site is connected to Netlify's managed git service.`)
      log(`Cloning from Netlify's managed git service...`)
      log()

      return cloneFromNetlifyGitService(options, command, args, siteInfo)
    }

    if (connectedRepoUrl) {
      log(`Site has a connected repository: ${chalk.dim(connectedRepoUrl)}`)
      log(`Cloning from the connected repository...`)
      log()

      const { repoUrl, repoName } = normalizeRepoUrl(connectedRepoUrl)
      const targetDir = args.targetDir ?? (await getTargetDir(`./${repoName}`))

      const cloneSpinner = startSpinner({ text: `Cloning repository to ${chalk.cyan(targetDir)}` })
      try {
        await cloneRepo(repoUrl, targetDir, options.debug ?? false)
      } catch (error) {
        cloneSpinner.error()
        return logAndThrowError(error)
      }
      cloneSpinner.success(`Cloned repository to ${chalk.cyan(targetDir)}`)

      await checkOutRequestedRef(options, targetDir)

      await finalizeClone(options, command, targetDir, { id: siteInfo.id, gitRemoteUrl: connectedRepoUrl })
      logCloneSuccess(targetDir)
    } else {
      log(`Site does not have a connected repository.`)
      log(`Cloning from Netlify's managed git service...`)
      log()

      return cloneFromNetlifyGitService(options, command, args, siteInfo)
    }
  } else {
    const { repoUrl, httpsUrl, repoName } = normalizeRepoUrl(args.repo)

    const targetDir = args.targetDir ?? (await getTargetDir(`./${repoName}`))

    const cloneSpinner = startSpinner({ text: `Cloning repository to ${chalk.cyan(targetDir)}` })
    try {
      await cloneRepo(repoUrl, targetDir, options.debug ?? false)
    } catch (error) {
      cloneSpinner.error()
      return logAndThrowError(error)
    }
    cloneSpinner.success(`Cloned repository to ${chalk.cyan(targetDir)}`)

    await checkOutRequestedRef(options, targetDir)

    // Use the normalized HTTPS URL as the canonical git URL for linking to ensure
    // we have a consistent URL format for looking up projects.
    await finalizeClone(options, command, targetDir, { id: options.id, name: options.name, gitRemoteUrl: httpsUrl })
    logCloneSuccess(targetDir, { devCommand: command.netlify.config.dev?.command })
  }
}

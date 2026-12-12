import { confirm, select } from '@inquirer/prompts'
import { isEmpty } from '../../utils/object-utilities.js'

import { type APIError, chalk, exit, log, logAndThrowError, netlifyCommand, warn } from '../../utils/command-helpers.js'
import getRepoData, { type RepoData, type RepoDataError } from '../../utils/get-repo-data.js'
import { ensureNetlifyIgnore } from '../../utils/gitignore.js'
import { configureRepo } from '../../utils/init/config.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import { track } from '../../utils/telemetry/index.js'
import type { BaseOptionValues } from '../base-command.js'
import type BaseCommand from '../base-command.js'
import { link } from '../link/link.js'
import { sitesCreate } from '../sites/sites-create.js'
import type { LocalState, SiteInfo } from '../../utils/types.js'
import { findProjectSetupBlocker } from '../../utils/init/agent-location.js'
import { type McpScope, setupAgentMcp } from '../../utils/init/agent-mcp.js'
import { setupAgentSkills } from '../../utils/init/agent-skills.js'
import { getBuildSettings, saveNetlifyToml } from '../../utils/init/utils.js'
import { type InitExitCode, LINKED_EXISTING_SITE_EXIT_CODE, LINKED_NEW_SITE_EXIT_CODE } from './constants.js'

const persistState = ({ siteInfo, state }: { siteInfo: SiteInfo; state: LocalState }): void => {
  // Save to .netlify/state.json file
  state.set('siteId', siteInfo.id)
}

const getRepoUrl = (siteInfo: SiteInfo): string => siteInfo.build_settings?.repo_url ?? ''

const logExistingAndExit = ({ siteInfo }: { siteInfo: SiteInfo }): never => {
  log()
  log(`This project has been initialized`)
  log()
  log(`Project Name:  ${chalk.cyan(siteInfo.name)}`)
  log(`Project Url:   ${chalk.cyan(siteInfo.ssl_url || siteInfo.url)}`)
  log(`Project Repo:  ${chalk.cyan(getRepoUrl(siteInfo))}`)
  log(`Project Id:    ${chalk.cyan(siteInfo.id)}`)
  log(`Admin URL:  ${chalk.cyan(siteInfo.admin_url)}`)
  log()
  log(`To disconnect this directory and create a new project (or link to another project ID)`)
  log(`1. Run ${chalk.cyanBright.bold(`${netlifyCommand()} unlink`)}`)
  log(`2. Then run ${chalk.cyanBright.bold(`${netlifyCommand()} init`)} again`)
  return exit()
}

const logLinkedWithoutGitAndExit = ({
  siteInfo,
  repoError,
}: {
  siteInfo: SiteInfo
  repoError: RepoDataError
}): never => {
  if (repoError.reason !== 'no-remote') {
    warn(`Could not read the git remote: ${repoError.error}`)
    log(`Fix the git remote, then run ${chalk.cyanBright.bold(`${netlifyCommand()} init`)} again to connect it.`)
  }
  log()
  log(`This folder is already linked to the Netlify project ${chalk.cyan(siteInfo.name)}`)
  log()
  log(`Project Url:   ${chalk.cyan(siteInfo.ssl_url || siteInfo.url)}`)
  log()
  log(`To deploy to this project, run ${chalk.cyanBright.bold(`${netlifyCommand()} deploy`)}.`)
  log(
    `To link this folder to a different project, run ${chalk.cyanBright.bold(
      `${netlifyCommand()} unlink`,
    )}, then ${chalk.cyanBright.bold(`${netlifyCommand()} init`)}.`,
  )
  return exit()
}

const canAnswerPrompts = (): boolean => isInteractive() || process.env.TESTING_PROMPTS === 'true'

const SHELL_SAFE_URL = /^https:\/\/[\w.-]+(:\d+)?\/[\w./-]+$/

const logNextStepsAndExit = ({
  command,
  linkedSiteInfo,
  repoData,
}: {
  command: BaseCommand
  linkedSiteInfo: SiteInfo | undefined
  repoData: RepoData | RepoDataError
}): never => {
  const run = (args: string): string => chalk.cyanBright.bold(`${netlifyCommand()} ${args}`)
  const teams = command.netlify.accounts
  const teamSlug = teams.length === 1 ? teams[0].slug : '<team-slug>'

  log()
  log('Project setup asks questions and there is no terminal to answer them in, so it was skipped.')
  log()
  if (linkedSiteInfo) {
    log(`This folder is linked to the Netlify project ${chalk.cyan(linkedSiteInfo.name)}.`)
    log()
    log(`To deploy to it, run ${run('deploy')}.`)
  } else {
    if (process.env.NETLIFY_SITE_ID) {
      log('NETLIFY_SITE_ID names a Netlify project that could not be used. See the warning above.')
      log('Set it to a project this account can access, or unset it. Then run one of:')
    } else if (command.netlify.state.get('siteId') === undefined) {
      log('This folder is not linked to a Netlify project yet. To continue without a terminal, run one of:')
    } else {
      log('The Netlify project saved as the link for this folder could not be used. See the warning above.')
      log(`If you are logged in to the right account, run ${run('unlink')} to remove the saved link. Then run one of:`)
    }
    log()
    if (!('error' in repoData) && SHELL_SAFE_URL.test(repoData.httpsUrl)) {
      log(`  ${run(`link --git-remote-url ${repoData.httpsUrl}`)}  links the project connected to this repository`)
    }
    log(`  ${run('link --id <project-id>')}  links an existing project`)
    log(`  ${run(`sites:create --name <name> --account-slug ${teamSlug}`)}  creates a project and links it`)
    if (teams.length > 1) {
      log()
      log(`Teams: ${teams.map(({ slug }) => slug).join(', ')}`)
      log('Ask the user which team a new project belongs in.')
    }
    log()
    log(`Then run ${run('deploy')} to deploy.`)
  }
  log(`To deploy on every push, run ${run('init')} in a terminal. It asks for access to the Git provider.`)
  return exit()
}

const ignoreLinkedSiteForThisRun = (command: BaseCommand): void => {
  const { site } = command.netlify
  command.siteId = undefined
  command.netlify.siteInfo = {} as SiteInfo
  command.netlify.site = {
    root: site.root,
    configPath: site.configPath,
    get id(): string | undefined {
      return command.siteId
    },
    set id(id: string) {
      site.id = id
    },
  }
}

const getLinkedSiteInfo = async (command: BaseCommand): Promise<SiteInfo | undefined> => {
  const { api, siteInfo } = command.netlify
  if (isEmpty(siteInfo)) {
    return undefined
  }
  if (siteInfo.name) {
    return siteInfo
  }
  try {
    return (await api.getSite({ siteId: siteInfo.id })) as unknown as SiteInfo
  } catch (error_) {
    const { status, message } = error_ as APIError
    const unusableLinks: Partial<Record<number, { reason: string; warning: string }>> = {
      403: {
        reason: 'forbidden',
        warning: `You don't have access to the Netlify project ${siteInfo.id} linked to this folder. Continuing without it.`,
      },
      404: {
        reason: 'not_found',
        warning: `The Netlify project ${siteInfo.id} linked to this folder no longer exists. Continuing without it.`,
      },
    }
    const unusableLink = unusableLinks[status]
    if (unusableLink === undefined) {
      return logAndThrowError(
        `Could not load the Netlify project ${siteInfo.id} linked to this folder (${
          status ? `status ${status.toString()}` : message
        }). Try again, or run ${chalk.cyanBright.bold(`${netlifyCommand()} unlink`)} to start over.`,
      )
    }
    warn(unusableLink.warning)
    await track('sites_unlinked', { siteId: siteInfo.id, kind: 'init', reason: unusableLink.reason })
    ignoreLinkedSiteForThisRun(command)
    if (command.netlify.accounts.length === 0) {
      await command.refreshAccounts()
    }
    return undefined
  }
}

/**
 * Creates and new site and exits the process
 */
const createNewSiteAndExit = async ({
  command,
  state,
  disableLinking,
  customizeExitMessage,
}: {
  command: BaseCommand
  state: LocalState
  disableLinking: boolean
  customizeExitMessage: InitExitMessageCustomizer | undefined
}): Promise<never> => {
  const siteInfo = await sitesCreate({}, command)

  log(`"${siteInfo.name}" project was created`)
  log()

  persistState({ state, siteInfo })

  if (!disableLinking) {
    const shouldConfigureBuild = await confirm({
      message: `Do you want to configure build settings? We'll suggest settings for your project automatically`,
    })
    if (shouldConfigureBuild) {
      const {
        cachedConfig: { configPath },
        config,
        repositoryRoot,
      } = command.netlify
      const { baseDir, buildCmd, buildDir, functionsDir } = await getBuildSettings({
        config,
        command,
      })
      await saveNetlifyToml({ repositoryRoot, config, configPath, baseDir, buildCmd, buildDir, functionsDir })
    }
  }

  log()
  const defaultExitMesage = `To deploy to this project, run ${chalk.cyanBright.bold(`${netlifyCommand()} deploy`)}.`
  log(customizeExitMessage?.(LINKED_NEW_SITE_EXIT_CODE, defaultExitMesage) ?? defaultExitMesage)
  return exit()
}

const logGitSetupInstructionsAndExit = (): never => {
  log()
  log(`${chalk.bold('To initialize a new git repo follow the steps below.')}

1. Initialize a new repo:

   ${chalk.cyanBright.bold('git init')}

2. Add your files

   ${chalk.cyanBright.bold('git add .')}

3. Commit your files

   ${chalk.cyanBright.bold("git commit -m 'initial commit'")}

4. Create a new repo in GitHub ${chalk.cyanBright.bold('https://github.com/new')}

5. Link the remote repo with this local directory

   ${chalk.cyanBright.bold('git remote add origin git@github.com:YourGithubName/your-repo-slug.git')}

6. Push up your files

   ${chalk.cyanBright.bold('git push -u origin main')}

7. Initialize your Netlify Site

   ${chalk.cyanBright.bold(`${netlifyCommand()} init`)}
`)
  return exit()
}

/**
 * Handles the case where no git remote was found.
 */
const handleNoGitRemoteAndExit = async ({
  command,
  error,
  state,
  disableLinking,
  customizeExitMessage,
}: {
  command: BaseCommand
  error?: unknown
  state: LocalState
  disableLinking: boolean
  customizeExitMessage: InitExitMessageCustomizer | undefined
}): Promise<never> => {
  log()
  log(chalk.yellow('No git remote was found, would you like to set one up?'))
  log(`
It is recommended that you initialize a project that has a remote repository in GitHub.

This will allow for Netlify Continuous deployment to build branch & PR previews.

For more details on Netlify CI check out the docs: http://bit.ly/2N0Jhy5
`)
  if (error === "Couldn't find origin url") {
    log(`Unable to find a remote origin URL. Please add a git remote.

git remote add origin https://github.com/YourUserName/RepoName.git
`)
  }

  const NEW_SITE_NO_GIT = 'Yes, create and deploy project manually'
  const NO_ABORT = 'No, I will connect this directory with GitHub first'

  const noGitRemoteChoice = await select({
    message: 'Do you want to create a Netlify project without a git repository?',
    choices: [NEW_SITE_NO_GIT, NO_ABORT],
  })

  if (noGitRemoteChoice === NEW_SITE_NO_GIT) {
    // TODO(ndhoule): Shove a custom error message in here
    return createNewSiteAndExit({ state, command, disableLinking, customizeExitMessage })
  }
  return logGitSetupInstructionsAndExit()
}

/**
 * Creates a new site or links an existing one to the repository
 */
const createOrLinkSiteToRepo = async (command: BaseCommand) => {
  const NEW_SITE = '+  Create & configure a new project'
  const EXISTING_SITE = '⇄  Connect this directory to an existing Netlify project'

  const initializeOpts = [EXISTING_SITE, NEW_SITE] as const

  const initChoice = await select({
    message: 'What would you like to do?',
    choices: initializeOpts,
  })

  // create site or search for one
  if (initChoice === NEW_SITE) {
    await track('sites_initStarted', {
      type: 'new site',
    })
    return await sitesCreate({}, command)
  }
  // run link command
  return await link({}, command)
}

const logExistingRepoSetupAndExit = ({
  repoUrl,
  siteName,
  customizeExitMessage,
}: {
  repoUrl: string
  siteName: string
  customizeExitMessage: InitExitMessageCustomizer | undefined
}): void => {
  log()
  log(chalk.underline.bold(`Success`))

  const defaultExitMessage = `This project "${siteName}" is configured to automatically deploy via ${repoUrl}.`
  log(customizeExitMessage?.(LINKED_EXISTING_SITE_EXIT_CODE, defaultExitMessage) ?? defaultExitMessage)
  // TODO add support for changing GitHub repo in site:config command
  exit()
}

type InitExitMessageCustomizer = (code: InitExitCode, defaultMessage: string) => string | undefined

export type InitOptionValues = BaseOptionValues & {
  disableLinking?: boolean | undefined
  force?: boolean | undefined
  gitRemoteName?: string | undefined
  manual?: boolean | undefined
  mcpScope?: 'project' | 'user' | undefined
  resetContext?: boolean | undefined
  resetMcpSetup?: boolean | undefined
  skipAgentSetup?: boolean | undefined
  skipMcpSetup?: boolean | undefined
}

type InitExtraOptions = {
  customizeExitMessage?: InitExitMessageCustomizer | undefined
  exitAfterConfiguringRepo?: boolean | undefined
  skipPromptsWithoutTerminal?: boolean | undefined
  setupAgentSkills?: boolean | undefined
  setupAgentMcp?: boolean | undefined
  resetContext?: boolean | undefined
  resetMcpSetup?: boolean | undefined
  mcpScope?: McpScope | undefined
}

const installAgentSkills = async (workingDir: string, reset: boolean): Promise<void> => {
  const result = await setupAgentSkills({ workingDir, reset })
  await track('sites_agentSkillsSetup', {
    installed: result.installed,
    directories: result.directories,
    skillsVersion: result.skillsVersion,
    resetContext: reset,
    ...result.summary,
  })
}

const addAgentMcp = async (command: BaseCommand, reset: boolean, scope: McpScope): Promise<void> => {
  const { repositoryRoot, state } = command.netlify
  const {
    selection,
    agents,
    failed = false,
  } = await setupAgentMcp({
    workingDir: repositoryRoot,
    store: state,
    scope,
    reset,
  })
  await track('sites_agentMcpSetup', { selection, agents, failed, scope, resetMcpSetup: reset })
}

const setUpAgents = async (
  command: BaseCommand,
  {
    skills,
    mcp,
    reset,
    resetMcp,
    mcpScope,
  }: { skills: boolean; mcp: boolean; reset: boolean; resetMcp: boolean; mcpScope: McpScope },
): Promise<void> => {
  if (!skills && !mcp) {
    return
  }
  const { repositoryRoot } = command.netlify
  log()
  const blocker = await findProjectSetupBlocker(repositoryRoot)
  const skillsBlocked = skills && blocker !== undefined
  const mcpBlocked = mcp && blocker !== undefined && (blocker.place === 'root' || mcpScope === 'project')
  if (blocker && (skillsBlocked || mcpBlocked)) {
    const skipped = [skillsBlocked && 'Netlify skills', mcpBlocked && 'the Netlify MCP server']
      .filter(Boolean)
      .join(' and ')
    log(`Skipped setting up ${skipped}: ${blocker.reason}.`)
    log(
      `  Run ${chalk.cyanBright.bold(`${netlifyCommand()} init`)} from your project folder to set up ${skipped} there.`,
    )
    await track('sites_agentSetupSkipped', { skills: skillsBlocked, mcp: mcpBlocked })
  }
  if (skills && !skillsBlocked) {
    await installAgentSkills(repositoryRoot, reset)
  }
  if (mcp && !mcpBlocked) {
    await addAgentMcp(command, resetMcp, mcpScope)
  }
}

export const init = async (
  options: InitOptionValues,
  command: BaseCommand,
  {
    customizeExitMessage,
    exitAfterConfiguringRepo = false,
    skipPromptsWithoutTerminal = false,
    setupAgentSkills: shouldSetupAgentSkills = false,
    setupAgentMcp: shouldSetupAgentMcp = false,
    resetContext = false,
    resetMcpSetup = false,
    mcpScope = 'project',
  }: InitExtraOptions = {},
): Promise<SiteInfo> => {
  command.setAnalyticsPayload({
    manual: options.manual,
    force: options.force,
    skipAgentSetup: options.skipAgentSetup,
    skipMcpSetup: options.skipMcpSetup,
    resetContext: options.resetContext,
    resetMcpSetup: options.resetMcpSetup,
    mcpScope,
  })

  const { repositoryRoot, state } = command.netlify

  // Check logged in status
  await command.authenticate()

  // Add .netlify to .gitignore file
  await ensureNetlifyIgnore(repositoryRoot)

  await setUpAgents(command, {
    skills: shouldSetupAgentSkills,
    mcp: shouldSetupAgentMcp,
    reset: resetContext,
    resetMcp: resetMcpSetup,
    mcpScope,
  })

  const promptsSkipped = skipPromptsWithoutTerminal && !canAnswerPrompts()
  const linkedSiteInfo = await getLinkedSiteInfo(command)
  if (linkedSiteInfo && getRepoUrl(linkedSiteInfo) && (!options.force || promptsSkipped)) {
    logExistingAndExit({ siteInfo: linkedSiteInfo })
  }

  // Look for local repo
  const repoData = await getRepoData({ workingDir: command.workingDir, remoteName: options.gitRemoteName })
  if ('error' in repoData && linkedSiteInfo) {
    return logLinkedWithoutGitAndExit({ siteInfo: linkedSiteInfo, repoError: repoData })
  }
  if (promptsSkipped) {
    return logNextStepsAndExit({ command, linkedSiteInfo, repoData })
  }
  if ('error' in repoData) {
    // TODO(ndhoule): Custom error messaage here
    return await handleNoGitRemoteAndExit({
      command,
      error: repoData.error,
      state,
      disableLinking: options.disableLinking ?? false,
      customizeExitMessage,
    })
  }

  const siteInfo = linkedSiteInfo ?? (await createOrLinkSiteToRepo(command))

  log()

  // Check for existing CI setup
  const remoteBuildRepo = getRepoUrl(siteInfo)
  if (remoteBuildRepo && !options.force) {
    logExistingRepoSetupAndExit({ siteName: siteInfo.name, repoUrl: remoteBuildRepo, customizeExitMessage })
  }

  persistState({ state, siteInfo })

  await configureRepo({ command, siteId: siteInfo.id, repoData, manual: options.manual ?? false })
  if (exitAfterConfiguringRepo) {
    const customErrorMessage = customizeExitMessage?.(LINKED_EXISTING_SITE_EXIT_CODE, '')
    if (customErrorMessage) {
      log(customErrorMessage)
    }
    return exit()
  }

  return siteInfo
}

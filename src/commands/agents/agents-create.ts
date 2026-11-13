import { chalk, logAndThrowError, log, logJson } from '../../utils/command-helpers.js'
import { promptSelect, promptText } from '../../utils/prompts/index.js'
import { startSpinner, stopSpinner } from '../../lib/spinner.js'
import type BaseCommand from '../base-command.js'
import type { AgentsCreateOptionValues } from './option_values.js'
import type { AgentRunner } from './types.js'
import { validatePrompt, validateAgent, formatStatus, getAgentName, resolveAgentAlias } from './utils.js'
import { AVAILABLE_AGENTS } from './constants.js'

export const agentsCreate = async (promptArg: string, options: AgentsCreateOptionValues, command: BaseCommand) => {
  const { api, site, siteInfo, apiOpts } = command.netlify

  await command.authenticate()

  const { prompt, agent: initialAgent, branch: initialBranch, model } = options

  let finalPrompt: string
  let agent = initialAgent
  let branch = initialBranch

  const isGitBased = Boolean(siteInfo.build_settings?.repo_branch)

  if (options.json && !prompt && !promptArg) {
    return logAndThrowError('Pass the prompt as an argument or with --prompt when using --json.')
  }
  if (options.json && !agent) {
    return logAndThrowError(
      `Pass --agent when using --json (${AVAILABLE_AGENTS.map(({ value }) => value).join(', ')}).`,
    )
  }

  // Interactive prompt if not provided
  if (!prompt && !promptArg) {
    finalPrompt = await promptText({
      message: 'What would you like the agent to do?',
      validate: (value) => {
        const result = validatePrompt(value ?? '')
        return typeof result === 'string' ? result : undefined
      },
    })
  } else {
    finalPrompt = (promptArg || prompt) ?? ''
  }

  const promptIsValid = validatePrompt(finalPrompt)
  if (promptIsValid !== true) {
    return logAndThrowError(promptIsValid)
  }

  // Agent selection if not provided
  if (!agent) {
    agent = await promptSelect({
      message: 'Which agent would you like to use?',
      options: AVAILABLE_AGENTS.map(({ name, value }) => ({ value, label: name })),
      initialValue: 'claude',
    })
  } else {
    agent = resolveAgentAlias(agent)
    const agentIsValid = validateAgent(agent)
    if (agentIsValid !== true) {
      return logAndThrowError(agentIsValid)
    }
  }

  if (isGitBased) {
    if (!branch && options.json) {
      branch = siteInfo.build_settings?.repo_branch
    } else if (!branch) {
      const defaultBranch = siteInfo.build_settings?.repo_branch

      const branchInput = await promptText({
        message: 'Which branch would you like to work on?',
        defaultValue: defaultBranch,
        validate: (value) => (value?.trim() ? undefined : 'Branch name is required'),
      })

      branch = branchInput.trim()
    }
  } else {
    branch = undefined
  }

  const createSpinner = startSpinner({ text: 'Creating agent task...' })

  try {
    // Create the agent runner using the same API format as the React UI
    const createParams = new URLSearchParams()
    createParams.set('site_id', site.id ?? '')

    const response = await fetch(
      `${apiOpts.scheme ?? 'https'}://${apiOpts.host ?? api.host}/api/v1/agent_runners?${createParams.toString()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${api.accessToken ?? ''}`,
          'Content-Type': 'application/json',
          'User-Agent': apiOpts.userAgent,
        },
        body: JSON.stringify({
          ...(branch ? { branch } : {}),
          prompt: finalPrompt,
          agent,
          model,
        }),
      },
    )

    if (!response.ok) {
      const errorData = (await response.json().catch(() => ({}))) as { error?: string }
      throw new Error(errorData.error ?? `HTTP ${response.status.toString()}: ${response.statusText}`)
    }

    const agentRunner = (await response.json()) as AgentRunner
    stopSpinner({ spinner: createSpinner })

    if (options.json) {
      logJson(agentRunner)
      return agentRunner
    }

    log(`${chalk.green('✓')} Agent task created successfully!`)
    log(``)
    log(chalk.bold('Details:'))
    log(`  Task ID: ${chalk.cyan(agentRunner.id)}`)
    log(`  Prompt: ${chalk.dim(finalPrompt)}`)
    log(`  Agent: ${chalk.cyan(getAgentName(agent))}${model ? ` (${model})` : ''}`)
    if (isGitBased && branch) {
      log(`  Branch: ${chalk.cyan(branch)}`)
    } else {
      log(`  Base: ${chalk.cyan('Latest production deployment')}`)
    }
    log(`  Status: ${formatStatus(agentRunner.state ?? 'new')}`)
    log(``)
    log(chalk.bold('Monitor progress:'))
    log(`  CLI: ${chalk.cyan(`netlify agents:show ${agentRunner.id}`)}`)
    log(
      `  View in browser: ${chalk.blue(
        `https://app.netlify.com/projects/${siteInfo.name}/agent-runs/${agentRunner.id}`,
      )}`,
    )
    log(``)
    log(
      chalk.dim(
        'Note: The agent task will run remotely on Netlify infrastructure and may take a few minutes to complete.',
      ),
    )

    return agentRunner
  } catch (error_) {
    const error = error_ as Error

    stopSpinner({ spinner: createSpinner, error: true })

    return logAndThrowError(`Failed to create agent task: ${error.message}`)
  }
}

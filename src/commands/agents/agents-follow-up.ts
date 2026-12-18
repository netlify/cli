import { chalk, log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import { promptText } from '../../utils/prompts/index.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import type BaseCommand from '../base-command.js'
import { followAndReport } from './agents-logs.js'
import { createRunsClient, isStopped } from './runs.js'
import type { AgentRunnerSession } from './types.js'
import { formatStatus, getAgentName, resolveAgentAlias, validateAgent, validatePrompt } from './utils.js'
import type { AgentsFollowUpOptionValues } from './option_values.js'

const readPrompt = async (promptArg: string | undefined, options: AgentsFollowUpOptionValues): Promise<string> => {
  const prompt = promptArg ?? options.prompt
  if (prompt) return prompt
  if (!isInteractive() || options.json) {
    return logAndThrowError('A prompt is required: pass it as an argument or with --prompt')
  }
  return promptText({
    message: 'What should the agent do next?',
    validate: (value) => {
      const result = validatePrompt(value ?? '')
      return typeof result === 'string' ? result : undefined
    },
  })
}

export const agentsFollowUp = async (
  id: string,
  promptArg: string | undefined,
  options: AgentsFollowUpOptionValues,
  command: BaseCommand,
) => {
  await command.authenticate()
  const { api } = command.netlify
  const runs = createRunsClient(command.netlify)

  const prompt = (await readPrompt(promptArg, options)).trim()
  const promptValid = validatePrompt(prompt)
  if (promptValid !== true) return logAndThrowError(promptValid)

  let agent = options.agent ? resolveAgentAlias(options.agent) : undefined
  if (agent) {
    const agentValid = validateAgent(agent)
    if (agentValid !== true) return logAndThrowError(agentValid)
  }

  let latest: AgentRunnerSession | undefined
  try {
    await runs.getRun(id)
    latest = await runs.getLatestSession(id)
  } catch (error) {
    return logAndThrowError((error as Error).message)
  }

  if (latest?.state === 'await_input') {
    return logAndThrowError(
      `The agent is waiting for an answer. Reply with: netlify agents:answer ${id}  (or skip it with --skip)`,
    )
  }
  if (latest && !isStopped(latest)) {
    return logAndThrowError(
      `The agent is still working on session ${latest.id}. Follow it with: netlify agents:logs ${id} --follow`,
    )
  }

  const previousAgent = latest?.agent_config?.agent
  agent ??= previousAgent
  const model = options.model ?? (agent === previousAgent ? latest?.agent_config?.model : undefined)

  let session: AgentRunnerSession
  try {
    session = (await api.createAgentRunnerSession({
      agent_runner_id: id,
      body: { prompt, agent, model, mode: options.ask ? 'ask' : undefined },
    })) as unknown as AgentRunnerSession
  } catch (error) {
    return logAndThrowError(`Failed to send the follow-up: ${(error as Error).message}`)
  }

  if (options.wait) {
    if (!options.json) {
      log(`${chalk.green('✓')} Follow-up sent${agent ? ` to ${getAgentName(agent)}` : ''}. Following the agent…\n`)
    }
    return followAndReport(runs, id, session, { json: options.json, full: options.full })
  }

  if (options.json) {
    logJson(session)
    return session
  }

  log(
    `${chalk.green('✓')} Follow-up sent${agent ? ` to ${getAgentName(agent)}` : ''}${options.ask ? ' (ask mode)' : ''}`,
  )
  log(`  Session: ${chalk.cyan(session.id)} ${formatStatus(session.state)}`)
  log(`  Follow it: ${chalk.cyan(`netlify agents:logs ${id} --follow`)}`)
  return session
}

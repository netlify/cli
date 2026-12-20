import { checkbox, input, select } from '@inquirer/prompts'

import { chalk, exit, log, logAndThrowError, logError, logJson } from '../../utils/command-helpers.js'
import { EXIT_CODES } from '../../utils/exit-codes.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import type BaseCommand from '../base-command.js'
import { followAndReport } from './agents-logs.js'
import { authorizationAsked, formatPendingInteraction } from './output.js'
import { createRunsClient, findPendingInteraction, type PendingInteraction } from './runs.js'
import type { AgentRunnerQuestion } from './types.js'
import type { AgentsAnswerOptionValues } from './option_values.js'

type Answer = string | string[] | null

const OTHER_CHOICE = '__other__'

const parseAnswer = (raw: string, question: AgentRunnerQuestion): Answer => {
  if (raw === '' || raw === '-') return null
  if (question.multiSelect && raw.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map(String)
    } catch {
      // Not JSON: use the text as a single choice.
    }
  }
  return question.multiSelect ? [raw] : raw
}

const askQuestion = async (question: AgentRunnerQuestion): Promise<Answer> => {
  const options = question.options ?? []
  if (options.length === 0) {
    return (await input({ message: question.question })).trim() || null
  }

  const choices = [
    ...options.map((option) => ({ name: option.label, value: option.label, description: option.description })),
    { name: 'Something else (type it)', value: OTHER_CHOICE },
  ]

  if (question.multiSelect) {
    const picked = await checkbox({ message: question.question, choices })
    if (!picked.includes(OTHER_CHOICE)) return picked
    return [...picked.filter((value) => value !== OTHER_CHOICE), await input({ message: 'Your answer:' })]
  }

  const picked = await select({ message: question.question, choices })
  return picked === OTHER_CHOICE ? input({ message: 'Your answer:' }) : picked
}

const reportUnanswered = (pending: PendingInteraction, runId: string, { json, project }: AgentsAnswerOptionValues) => {
  if (json) {
    logJson({
      run_id: runId,
      session_id: pending.session.id,
      ref_id: pending.refId,
      type: pending.interaction.type,
      questions: pending.questions,
    })
  } else {
    log(formatPendingInteraction(pending, runId, project))
  }
  process.exitCode = EXIT_CODES.NON_INTERACTIVE_PROMPT
}

export const agentsAnswer = async (
  id: string,
  answers: string[],
  options: AgentsAnswerOptionValues,
  command: BaseCommand,
) => {
  await command.authenticate()
  const { api } = command.netlify
  const runs = createRunsClient(command.netlify)

  let pending: PendingInteraction | undefined
  try {
    const session = await runs.resolveSession(id, options.session)
    pending = findPendingInteraction(session)
    if (!pending) {
      return logAndThrowError(
        `The agent is not waiting for an answer (session ${session.id} is ${session.state.replace('_', ' ')})`,
      )
    }
  } catch (error) {
    return logAndThrowError((error as Error).message)
  }

  let body: { refId: string; response?: Answer[]; skipped?: boolean; instruction?: string }
  if (options.skip) {
    body = { refId: pending.refId, skipped: true, instruction: options.instruction }
  } else if (pending.interaction.type !== 'question') {
    const asked = authorizationAsked(pending.interaction, options.project)
    return logAndThrowError(
      asked
        ? `The agent is waiting for ${asked.service} to be connected. Connect it with ${asked.commands.join(' and ')}, or skip it with --skip`
        : `The agent is waiting on a ${pending.interaction.type.replace('_', ' ')}, which can only be skipped (--skip)`,
    )
  } else if (answers.length > 0) {
    if (answers.length !== pending.questions.length) {
      logError(
        `The agent asked ${pending.questions.length.toString()} question(s) but ${answers.length.toString()} answer(s) were given. Pass one answer per question, in order ("-" skips one).`,
      )
      return exit(EXIT_CODES.USAGE_ERROR)
    }
    body = { refId: pending.refId, response: answers.map((raw, index) => parseAnswer(raw, pending.questions[index])) }
  } else if (isInteractive() && !options.json) {
    log(chalk.magenta.bold('The agent has a question:'))
    const response: Answer[] = []
    for (const question of pending.questions) {
      response.push(await askQuestion(question))
    }
    body = { refId: pending.refId, response }
  } else {
    reportUnanswered(pending, id, options)
    return
  }

  try {
    await api.answerAgentRunnerSession({
      agent_runner_id: id,
      agent_runner_session_id: pending.session.id,
      body,
    })
  } catch (error) {
    return logAndThrowError(`Failed to answer the agent: ${(error as Error).message}`)
  }

  if (options.wait) {
    if (!options.json) log(`${chalk.green('✓')} Answer sent. Following the agent…\n`)
    return followAndReport(runs, id, pending.session, {
      json: options.json,
      printed: pending.session.steps?.length ?? 0,
      answeredRefId: pending.refId,
      project: options.project,
    })
  }

  if (options.json) {
    logJson({ run_id: id, session_id: pending.session.id, ref_id: pending.refId, ...body })
    return body
  }
  log(`${chalk.green('✓')} ${options.skip ? 'Skipped' : 'Answer sent'}. The agent is continuing.`)
  log(`  Follow it: ${chalk.cyan(`netlify agents:logs ${id} --follow`)}`)
  return body
}

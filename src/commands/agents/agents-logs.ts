import type { OptionValues } from 'commander'

import { log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import type BaseCommand from '../base-command.js'
import {
  exitCodeForSession,
  formatPendingInteraction,
  formatSessionOutcome,
  formatStep,
  type HintOptions,
} from './output.js'
import { createRunsClient, findPendingInteraction, isStopped, type RunsClient } from './runs.js'
import type { AgentRunnerSession, AgentRunnerSessionStep } from './types.js'

interface AgentLogsOptions extends OptionValues {
  project?: string
  session?: string
  follow?: boolean
  full?: boolean
  json?: boolean
}

const writeJsonLine = (value: unknown) => {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

export const printSteps = (
  steps: AgentRunnerSessionStep[],
  session: AgentRunnerSession,
  { json, full, offset = 0 }: { json?: boolean; full?: boolean; offset?: number },
) => {
  steps.forEach((step, index) => {
    if (json) {
      writeJsonLine({ type: 'step', session_id: session.id, index: offset + index, step })
    } else {
      log(formatStep(step, { full }))
    }
  })
}

const describeStop = async (runs: RunsClient, runId: string, session: AgentRunnerSession, hints: HintOptions) => {
  const pending = findPendingInteraction(session)
  if (pending) return formatPendingInteraction(pending, runId, hints)
  const hasDiff = session.state === 'done' ? (await runs.getRun(runId)).has_result_diff === true : false
  return formatSessionOutcome(session, runId, { ...hints, hasDiff })
}

/**
 * Streams a session's activity log until the agent stops, then reports where it stopped.
 * Shared by `agents:logs --follow`, `agents:follow-up --wait` and `agents:answer --wait`.
 */
export const followAndReport = async (
  runs: RunsClient,
  runId: string,
  session: AgentRunnerSession,
  {
    json,
    full,
    printed = 0,
    answeredRefId,
    project,
  }: { json?: boolean; full?: boolean; printed?: number; answeredRefId?: string; project?: string },
): Promise<AgentRunnerSession> => {
  const final = await runs.followSession(
    runId,
    session.id,
    (steps, current, offset) => {
      printSteps(steps, current, { json, full, offset })
    },
    { printed, answeredRefId },
  )

  const pending = findPendingInteraction(final)
  if (json) {
    writeJsonLine({
      type: 'stopped',
      session_id: final.id,
      state: final.state,
      interrupt_reason: final.interrupt_reason ?? null,
      result: final.result ?? null,
      pending_interaction: pending
        ? { ref_id: pending.refId, type: pending.interaction.type, questions: pending.questions }
        : null,
    })
  } else {
    log('')
    log(await describeStop(runs, runId, final, { project }))
  }
  process.exitCode = exitCodeForSession(final)
  return final
}

export const agentsLogs = async (id: string, options: AgentLogsOptions, command: BaseCommand) => {
  await command.authenticate()
  const runs = createRunsClient(command.netlify)

  let session: AgentRunnerSession
  try {
    session = await runs.resolveSession(id, options.session)
  } catch (error) {
    return logAndThrowError(`Failed to read agent run logs: ${(error as Error).message}`)
  }

  const steps = session.steps ?? []

  if (!options.follow) {
    if (options.json) {
      logJson({ run_id: id, session_id: session.id, state: session.state, steps })
      return session
    }
    printSteps(steps, session, { full: options.full })
    if (isStopped(session)) {
      log('')
      log(await describeStop(runs, id, session, { project: options.project }))
    }
    return session
  }

  printSteps(steps, session, { json: options.json, full: options.full })
  try {
    return await followAndReport(runs, id, session, {
      json: options.json,
      full: options.full,
      printed: steps.length,
      project: options.project,
    })
  } catch (error) {
    return logAndThrowError(`Lost track of the agent run: ${(error as Error).message}`)
  }
}

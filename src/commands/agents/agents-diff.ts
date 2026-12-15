import type { OptionValues } from 'commander'

import { chalk, isLogSuppressed, log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import type BaseCommand from '../base-command.js'
import { createRunsClient } from './runs.js'

interface AgentDiffOptions extends OptionValues {
  session?: string
  json?: boolean
}

export const colorizeDiff = (diff: string) =>
  diff
    .split('\n')
    .map((line) => {
      if (line.startsWith('diff --git') || line.startsWith('index ')) return chalk.bold(line)
      if (line.startsWith('+++') || line.startsWith('---')) return chalk.bold(line)
      if (line.startsWith('@@')) return chalk.cyan(line)
      if (line.startsWith('+')) return chalk.green(line)
      if (line.startsWith('-')) return chalk.red(line)
      return line
    })
    .join('\n')

export const agentsDiff = async (id: string, options: AgentDiffOptions, command: BaseCommand) => {
  await command.authenticate()
  const runs = createRunsClient(command.netlify)

  let diff: string
  try {
    diff = options.session ? await runs.getSessionDiff(id, options.session, 'result') : await runs.getRunDiff(id)
  } catch (error) {
    return logAndThrowError(`Failed to fetch the agent run diff: ${(error as Error).message}`)
  }

  if (options.json) {
    logJson({ run_id: id, session_id: options.session ?? null, diff })
    return diff
  }

  if (!diff) {
    const message = options.session ? 'This session changed no files.' : 'This agent run changed no files.'
    if (process.stdout.isTTY) log(chalk.dim(message))
    else if (!isLogSuppressed()) process.stderr.write(`${message}\n`)
    return diff
  }

  const patch = diff.endsWith('\n') ? diff : `${diff}\n`
  process.stdout.write(process.stdout.isTTY ? colorizeDiff(patch) : patch)
  return diff
}

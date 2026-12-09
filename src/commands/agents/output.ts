import { chalk } from '../../utils/command-helpers.js'
import { EXIT_CODES } from '../../utils/exit-codes.js'
import type { PendingInteraction } from './runs.js'
import type { AgentRunnerSession, AgentRunnerSessionStep } from './types.js'
import { formatStatus } from './utils.js'

const DEFAULT_MAX_LINES = 8
const TITLE_MAX_LINES = 3

const indent = (text: string, prefix = '    ') =>
  text
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n')

const clipLines = (text: string, maxLines: number) => {
  const lines = text.replace(/^```\w*\n?|\n?```$/g, '').split('\n')
  if (lines.length <= maxLines) return lines.join('\n')
  return `${lines.slice(0, maxLines).join('\n')}\n${chalk.dim(`… ${(lines.length - maxLines).toString()} more lines (use --full)`)}`
}

export const formatStep = (step: AgentRunnerSessionStep, { full = false }: { full?: boolean } = {}): string => {
  const category = step.category ?? 'step'
  if (category === 'question') return `${chalk.magenta('?')} ${chalk.magenta('Waiting for an answer')}`
  if (category === 'agent-message') return `${chalk.cyan('●')} ${step.message ?? step.title ?? ''}`

  const title = full ? (step.title ?? category) : clipLines(step.title ?? category, TITLE_MAX_LINES)
  const header = `${chalk.dim('▸')} ${category === 'environment' || category === 'deployment' ? chalk.dim(title) : title}`
  if (!step.message) return header
  const body = full ? step.message : clipLines(step.message, DEFAULT_MAX_LINES)
  return `${header}\n${chalk.dim(indent(body))}`
}

// Double quotes read the same in POSIX shells, PowerShell and Command Prompt when nothing inside them expands.
export const shellQuote = (value: string) => {
  if (/^[\w@+=:,./-]+$/.test(value)) return value
  if (!/["$`\\!%]/.test(value)) return `"${value}"`
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export interface HintOptions {
  /** The `--project` the user passed, so suggested commands also work outside a linked directory. */
  project?: string
}

export const agentsCommand = (subcommand: string, runId: string, rest = '', { project }: HintOptions = {}) =>
  `netlify agents:${subcommand} ${runId}${rest}${project ? ` --project ${shellQuote(project)}` : ''}`

export const formatPendingInteraction = (
  pending: PendingInteraction,
  runId: string,
  hints: HintOptions = {},
): string => {
  const lines: string[] = []
  if (pending.interaction.type !== 'question') {
    lines.push(chalk.magenta(`The agent is waiting on a ${pending.interaction.type.replace('_', ' ')}.`))
    lines.push(
      `Skip it with ${chalk.cyan(agentsCommand('answer', runId, ' --skip', hints))}, or handle it in the Netlify UI.`,
    )
    return lines.join('\n')
  }
  lines.push(chalk.magenta.bold('The agent has a question:'))
  pending.questions.forEach((question, index) => {
    lines.push(`  ${(index + 1).toString()}. ${question.question}`)
    for (const option of question.options ?? []) {
      lines.push(`     - ${option.label}${option.description ? chalk.dim(`: ${option.description}`) : ''}`)
    }
  })
  const answers = pending.questions.map((question) => question.options?.[0]?.label ?? '…')
  const separator = answers.some((answer) => answer.startsWith('-')) ? '-- ' : ''
  const example = `${separator}${answers.map(shellQuote).join(' ')}`
  lines.push('')
  // --project goes before the answers: after `--`, it would be read as one.
  lines.push(`Answer with ${chalk.cyan(`${agentsCommand('answer', runId, '', hints)} ${example}`)}`)
  return lines.join('\n')
}

const INTERRUPT_REASONS: Record<string, string> = {
  credit_reserve: 'The team ran out of credits. Add credits, then send a follow-up to continue.',
}

export const describeInterruption = (session: AgentRunnerSession): string | undefined => {
  if (session.state !== 'interrupted') return undefined
  if (session.credit_limit_exceeded && !session.interrupt_reason) return INTERRUPT_REASONS.credit_reserve
  if (!session.interrupt_reason) return undefined
  return INTERRUPT_REASONS[session.interrupt_reason] ?? `Interrupted: ${session.interrupt_reason.replaceAll('_', ' ')}.`
}

export const formatSessionOutcome = (
  session: AgentRunnerSession,
  runId: string,
  { hasDiff = true, ...hints }: HintOptions & { hasDiff?: boolean } = {},
): string => {
  const lines = [`${chalk.bold('Session')} ${chalk.cyan(session.id)}: ${formatStatus(session.state)}`]
  const interruption = describeInterruption(session)
  if (interruption) lines.push(chalk.yellow(interruption))
  if (session.result) lines.push('', session.result.trim())
  if (session.deploy_url) lines.push('', `Preview: ${chalk.blue(session.deploy_url)}`)
  if (session.state === 'done') {
    lines.push('', chalk.bold('Next:'))
    if (hasDiff) lines.push(`  Changes:   ${chalk.cyan(agentsCommand('diff', runId, '', hints))}`)
    lines.push(`  Continue:  ${chalk.cyan(agentsCommand('follow-up', runId, ' "…"', hints))}`)
  }
  return lines.join('\n')
}

/**
 * Maps where a session stopped to the CLI's exit code contract, so scripts can branch on it.
 */
export const exitCodeForSession = (session: AgentRunnerSession): number => {
  switch (session.state) {
    case 'done':
      return EXIT_CODES.SUCCESS
    case 'await_input':
      return EXIT_CODES.NON_INTERACTIVE_PROMPT
    default:
      return EXIT_CODES.GENERAL_ERROR
  }
}

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { findPendingInteraction } from './runs.js'
import type { AgentRunner, AgentRunnerInteraction, AgentRunnerQuestion, AgentRunnerSession } from './types.js'

export const handoffPath = (repoRoot: string, runId: string) => join(repoRoot, '.netlify', 'agent-runs', `${runId}.md`)

const formatAnswer = (answer: string | string[] | null | undefined, question: AgentRunnerQuestion) => {
  if (answer === null || answer === undefined) return '(skipped)'
  const withDescription = (label: string) => {
    const description = question.options?.find((option) => option.label === label)?.description
    return description ? `${label} (${description})` : label
  }
  return Array.isArray(answer) ? answer.map(withDescription).join('; ') : withDescription(answer)
}

const describeResponse = (interaction: AgentRunnerInteraction, question: AgentRunnerQuestion, index: number) => {
  if (interaction.status === 'pending') return '(not answered yet)'
  if (interaction.response) return formatAnswer(interaction.response[index], question)
  return interaction.instruction ? `(skipped, with the instruction: ${interaction.instruction})` : '(skipped)'
}

const clarifications = (session: AgentRunnerSession): string[] =>
  Object.values(session.interactions ?? {})
    .filter((interaction) => interaction.type === 'question' && Array.isArray(interaction.payload))
    .flatMap((interaction) =>
      (interaction.payload as AgentRunnerQuestion[]).map(
        (question, index) => `- Q: ${question.question}\n  A: ${describeResponse(interaction, question, index)}`,
      ),
    )

/**
 * Renders everything a local agent needs to pick up an agent run: what was asked, what the agent
 * was told in answer to its questions, what it reported back, and how to keep the run going.
 */
export const renderHandoff = ({
  runner,
  sessions,
  dashboardUrl,
  branch,
  baseSha,
}: {
  runner: AgentRunner
  sessions: AgentRunnerSession[]
  dashboardUrl: string
  branch?: string
  baseSha?: string
}): string => {
  const lines = [
    `# Agent run: ${runner.title ?? runner.id}`,
    '',
    `This file is the history of a Netlify agent run, pulled with \`netlify agents:pull\`. Read it before continuing this work: it records what was asked, the answers given to the agent's questions, and what the agent reported doing.`,
    '',
    `- Run: ${runner.id} (${runner.state ?? 'unknown'})`,
    `- Dashboard: ${dashboardUrl}`,
  ]
  if (branch) lines.push(`- Local branch: ${branch}${baseSha ? ` (based on ${baseSha.slice(0, 12)})` : ''}`)
  if (runner.latest_session_deploy_url) lines.push(`- Latest preview: ${runner.latest_session_deploy_url}`)

  sessions.forEach((session, index) => {
    lines.push(
      '',
      `## Session ${(index + 1).toString()}: ${session.state}${session.mode === 'ask' ? ' (ask mode)' : ''}`,
    )
    lines.push('', '### Request', '', session.prompt.trim())
    const answers = clarifications(session)
    if (answers.length > 0) lines.push('', '### Clarifications', '', ...answers)
    lines.push('', '### Result', '', session.result?.trim() ?? '(no result reported)')
  })

  const latest = sessions.at(-1)
  const pending = latest ? findPendingInteraction(latest) : undefined
  if (pending) {
    lines.push('', '## Waiting for an answer', '')
    pending.questions.forEach((question) => lines.push(`- ${question.question}`))
    lines.push('', `Reply with \`netlify agents:answer ${runner.id}\`.`)
  }

  lines.push(
    '',
    '## Continue',
    '',
    `- Keep working locally on this branch, or send the run more work: \`netlify agents:follow-up ${runner.id} "<prompt>" --wait\``,
    `- Command-by-command activity of a session: \`netlify agents:logs ${runner.id} --session <session id>\``,
    `- Changes made by one session: \`netlify agents:diff ${runner.id} --session <session id>\``,
    '',
    'Session IDs, oldest first:',
    ...sessions.map((session, index) => `${(index + 1).toString()}. ${session.id}`),
    '',
  )
  return lines.join('\n')
}

export const writeHandoff = async (path: string, content: string) => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

import { stripVTControlCharacters } from 'node:util'

import { describe, expect, test } from 'vitest'

import {
  describeInterruption,
  exitCodeForSession,
  formatPendingInteraction,
  formatSessionOutcome,
  formatStep,
  shellQuote,
} from '../../../../src/commands/agents/output.js'
import type { PendingInteraction } from '../../../../src/commands/agents/runs.js'
import type { AgentRunnerSession } from '../../../../src/commands/agents/types.js'

const plain = (text: string) => stripVTControlCharacters(text)

const session = (overrides: Partial<AgentRunnerSession> = {}): AgentRunnerSession => ({
  id: 'session_1',
  agent_runner_id: 'run_1',
  state: 'done',
  created_at: '2024-01-15T10:30:00.000Z',
  updated_at: '2024-01-15T10:30:00.000Z',
  prompt: 'Add a page',
  ...overrides,
})

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${(index + 1).toString()}`).join('\n')

describe('formatStep', () => {
  test('shows agent messages and questions in their own style', () => {
    expect(plain(formatStep({ category: 'agent-message', message: 'Working on it' }))).toBe('● Working on it')
    expect(plain(formatStep({ category: 'question' }))).toBe('? Waiting for an answer')
  })

  test('strips the code fence around command output and indents it', () => {
    const output = plain(formatStep({ category: 'run-command', title: 'Run `ls`', message: '```\nindex.html\n```' }))
    expect(output).toBe('▸ Run `ls`\n    index.html')
  })

  test('clips long command output and long command lines unless --full', () => {
    const step = { category: 'run-command', title: lines(5), message: lines(20) }

    const clipped = plain(formatStep(step))
    expect(clipped).toContain('line 3\n… 2 more lines (use --full)')
    expect(clipped).toContain('line 8\n    … 12 more lines (use --full)')
    expect(clipped).not.toContain('line 20')

    const full = plain(formatStep(step, { full: true }))
    expect(full).toContain('line 20')
    expect(full).not.toContain('use --full')
  })

  test('falls back to the category when a step has no title', () => {
    expect(plain(formatStep({ category: 'deployment' }))).toBe('▸ deployment')
  })
})

describe('formatPendingInteraction', () => {
  const pending = (interaction: PendingInteraction['interaction'], questions: PendingInteraction['questions']) => ({
    refId: 'ref_1',
    session: session({ state: 'await_input' }),
    interaction,
    questions,
  })

  test('lists questions and options with a ready-to-run answer command', () => {
    const output = plain(
      formatPendingInteraction(
        pending({ type: 'question', status: 'pending' }, [
          {
            question: 'Which fields?',
            options: [
              { label: 'Name and email', description: 'The minimum needed to reply' },
              { label: 'Name, email and message' },
            ],
          },
          { question: 'Anything else?' },
        ]),
        'run_1',
      ),
    )

    expect(output).toContain(
      '1. Which fields?\n     - Name and email: The minimum needed to reply\n     - Name, email and message',
    )
    expect(output).toContain('2. Anything else?')
    expect(output).toContain('netlify agents:answer run_1 "Name and email" "…"')
  })

  test('puts answers that look like options after --', () => {
    const output = plain(
      formatPendingInteraction(
        pending({ type: 'question', status: 'pending' }, [
          { question: 'Which flag?', options: [{ label: '--skip' }] },
          { question: 'Anything else?' },
        ]),
        'run_1',
      ),
    )

    expect(output).toContain('netlify agents:answer run_1 -- --skip "…"')
  })

  test('explains that other interactions can only be skipped', () => {
    const output = plain(formatPendingInteraction(pending({ type: 'setup_request', status: 'pending' }, []), 'run_1'))

    expect(output).toContain('waiting on a setup request')
    expect(output).toContain('netlify agents:answer run_1 --skip')
  })

  test('gives the command that connects the service an authorization waits for', () => {
    const output = plain(
      formatPendingInteraction(
        pending({ type: 'authorization', status: 'pending', payload: { service: 'mailchimp' } }, []),
        'run_1',
      ),
    )

    expect(output).toContain('The agent is waiting for mailchimp to be connected.')
    expect(output).toContain(
      'Connect it with netlify connectors:connect mailchimp --surface agent, and the agent continues.',
    )
    expect(output).toContain('Or skip it with netlify agents:answer run_1 --skip.')
  })

  test('gives a command per surface when an authorization waits for both', () => {
    const output = plain(
      formatPendingInteraction(
        pending({ type: 'authorization', status: 'pending', payload: { service: 'mailchimp', surface: 'both' } }, []),
        'run_1',
      ),
    )

    expect(output).toContain(
      'netlify connectors:connect mailchimp --surface agent and netlify connectors:connect mailchimp --surface runtime',
    )
  })

  test('keeps the project the command was given in the connect commands', () => {
    const output = plain(
      formatPendingInteraction(
        pending({ type: 'authorization', status: 'pending', payload: { service: 'mailchimp', surface: 'both' } }, []),
        'run_1',
        'my site',
      ),
    )

    expect(output).toContain(
      'netlify connectors:connect mailchimp --surface agent --project "my site" and netlify connectors:connect mailchimp --surface runtime --project "my site"',
    )
  })

  test('falls back to the skip hint for an authorization that names no service', () => {
    const output = plain(formatPendingInteraction(pending({ type: 'authorization', status: 'pending' }, []), 'run_1'))

    expect(output).toContain('waiting on a authorization')
    expect(output).toContain('handle it in the Netlify UI')
  })
})

describe('shellQuote', () => {
  test('leaves plain words alone, double-quotes text that nothing expands, and single-quotes the rest', () => {
    expect(shellQuote('yes')).toBe('yes')
    expect(shellQuote('Name and email')).toBe('"Name and email"')
    expect(shellQuote("it's")).toBe('"it\'s"')
    expect(shellQuote('$HOME')).toBe("'$HOME'")
    expect(shellQuote('Say "hi"')).toBe(`'Say "hi"'`)
  })
})

describe('describeInterruption', () => {
  test('explains running out of credits', () => {
    const message = 'The team ran out of credits. Add credits, then send a follow-up to continue.'
    expect(describeInterruption(session({ state: 'interrupted', interrupt_reason: 'credit_reserve' }))).toBe(message)
    expect(describeInterruption(session({ state: 'interrupted', credit_limit_exceeded: true }))).toBe(message)
  })

  test('falls back to the raw reason, and says nothing for other states', () => {
    expect(describeInterruption(session({ state: 'interrupted', interrupt_reason: 'host_shutdown' }))).toBe(
      'Interrupted: host shutdown.',
    )
    expect(describeInterruption(session({ state: 'interrupted' }))).toBeUndefined()
    expect(describeInterruption(session({ state: 'done', interrupt_reason: 'credit_reserve' }))).toBeUndefined()
  })
})

describe('formatSessionOutcome', () => {
  test('shows the result, the preview and next steps for a finished session', () => {
    const output = plain(
      formatSessionOutcome(session({ result: '\nAdded a page.\n', deploy_url: 'https://preview.example' }), 'run_1'),
    )

    expect(output).toContain('Session session_1: DONE\n\nAdded a page.\n\nPreview: https://preview.example')
    expect(output).toContain('netlify agents:diff run_1')
  })

  test('shows why a session was interrupted, without next steps', () => {
    const output = plain(
      formatSessionOutcome(session({ state: 'interrupted', interrupt_reason: 'credit_reserve' }), 'run_1'),
    )

    expect(output).toContain('The team ran out of credits.')
    expect(output).not.toContain('Next:')
  })
})

describe('exitCodeForSession', () => {
  test.each([
    ['done', 0],
    ['await_input', 4],
    ['interrupted', 1],
    ['error', 1],
    ['cancelled', 1],
  ] as const)('%s exits %i', (state, code) => {
    expect(exitCodeForSession(session({ state }))).toBe(code)
  })
})

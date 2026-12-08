import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { handoffPath, renderHandoff } from '../../../../src/commands/agents/handoff.js'
import type { AgentRunner, AgentRunnerSession } from '../../../../src/commands/agents/types.js'

const runner: AgentRunner = {
  id: 'run_1',
  state: 'done',
  title: 'Contact form',
  created_at: '2024-01-15T10:30:00.000Z',
  updated_at: '2024-01-15T10:30:00.000Z',
  latest_session_deploy_url: 'https://preview.example',
}

const session = (overrides: Partial<AgentRunnerSession>): AgentRunnerSession => ({
  id: 'session_1',
  agent_runner_id: 'run_1',
  state: 'done',
  created_at: '2024-01-15T10:30:00.000Z',
  updated_at: '2024-01-15T10:30:00.000Z',
  prompt: 'Add a contact form',
  ...overrides,
})

const render = (sessions: AgentRunnerSession[]) =>
  renderHandoff({
    runner,
    sessions,
    dashboardUrl: 'https://app.netlify.com/projects/site/agent-runs/run_1',
    branch: 'agents/run_1',
    baseSha: '0123456789abcdef0123',
  })

describe('renderHandoff', () => {
  test('records each session with its request, clarifications and result', () => {
    const output = render([
      session({
        result: 'Added the page.',
        interactions: {
          a: {
            type: 'question',
            status: 'answered',
            payload: [
              {
                question: 'Which fields?',
                options: [{ label: 'Name and email', description: 'The minimum needed to reply' }],
              },
              {
                question: 'Where should submissions go?',
                multiSelect: true,
                options: [{ label: 'Email', description: 'Sent to the site owner' }, { label: 'Dashboard' }],
              },
              { question: 'Add a thank-you page?' },
            ],
            response: ['Name and email', ['Email', 'Dashboard'], null],
          },
          b: { type: 'question', status: 'dismissed', payload: [{ question: 'Which spam protection?' }] },
          c: { type: 'authorization', status: 'skipped', payload: {} },
        },
      }),
      session({ id: 'session_2', prompt: 'Which files changed?', mode: 'ask' }),
    ])

    expect(output).toContain('# Agent run: Contact form')
    expect(output).toContain('- Local branch: agents/run_1 (based on 0123456789ab)')
    expect(output).toContain('- Latest preview: https://preview.example')
    expect(output).toContain('## Session 1: done\n\n### Request\n\nAdd a contact form')
    expect(output).toContain('- Q: Which fields?\n  A: Name and email (The minimum needed to reply)')
    expect(output).toContain('- Q: Where should submissions go?\n  A: Email (Sent to the site owner); Dashboard')
    expect(output).toContain('- Q: Add a thank-you page?\n  A: (skipped)')
    expect(output).toContain('- Q: Which spam protection?\n  A: (skipped)')
    expect(output).toContain('### Result\n\nAdded the page.')
    expect(output).toContain('## Session 2: done (ask mode)')
    expect(output).toContain('### Result\n\n(no result reported)')
    expect(output).toContain('1. session_1\n2. session_2')
    expect(output).not.toContain('## Waiting for an answer')
  })

  test('calls out a question that is still waiting for an answer', () => {
    const output = render([
      session({
        state: 'await_input',
        interactions: {
          a: { type: 'question', status: 'pending', payload: [{ question: 'Which fields?' }] },
        },
      }),
    ])

    expect(output).toContain('- Q: Which fields?\n  A: (not answered yet)')
    expect(output).toContain('## Waiting for an answer\n\n- Which fields?\n\nReply with `netlify agents:answer run_1`.')
  })
})

describe('handoffPath', () => {
  test('lives under .netlify/agent-runs', () => {
    expect(handoffPath('/repo', 'run_1')).toBe(join('/repo', '.netlify', 'agent-runs', 'run_1.md'))
  })
})

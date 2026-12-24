import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type BaseCommand from '../../../../src/commands/base-command.js'
import { agentsAnswer } from '../../../../src/commands/agents/agents-answer.js'
import type { AgentRunnerQuestion, AgentRunnerSession } from '../../../../src/commands/agents/types.js'

const prompts = vi.hoisted(() => ({ input: vi.fn(), select: vi.fn(), checkbox: vi.fn() }))

vi.mock('@inquirer/prompts', () => prompts)
vi.mock('../../../../src/utils/scripted-commands.js', () => ({ isInteractive: () => true }))

const OTHER = '__other__'

const waitingSession = (questions: AgentRunnerQuestion[]): AgentRunnerSession => ({
  id: 'session_1',
  agent_runner_id: 'run_1',
  state: 'await_input',
  created_at: '2024-01-15T10:30:00.000Z',
  updated_at: '2024-01-15T10:30:00.000Z',
  prompt: 'Add a contact form',
  interactions: { ref_1: { type: 'question', status: 'pending', payload: questions } },
})

const answer = async (questions: AgentRunnerQuestion[]) => {
  const api = {
    getAgentRunner: vi.fn().mockResolvedValue({ id: 'run_1' }),
    listAgentRunnerSessions: vi.fn().mockResolvedValue([waitingSession(questions)]),
    getAgentRunnerSession: vi.fn().mockResolvedValue(waitingSession(questions)),
    answerAgentRunnerSession: vi.fn().mockResolvedValue({}),
  }
  const command = { authenticate: vi.fn(), netlify: { api, apiOpts: { userAgent: 'test' } } }
  await agentsAnswer('run_1', [], {}, command as unknown as BaseCommand)
  return api.answerAgentRunnerSession.mock.calls[0][0] as { body: { refId: string; response: unknown[] } }
}

describe('agents:answer prompts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('offers the options plus free text, and sends every answer in order', async () => {
    const fields = { question: 'Which fields?', options: [{ label: 'Name and email', description: 'The minimum' }] }
    const destination = { question: 'Where should submissions go?', options: [{ label: 'Email' }] }
    const notify = {
      question: 'Who gets notified?',
      multiSelect: true,
      options: [{ label: 'Owner' }, { label: 'Team' }],
    }
    const extra = { question: 'Anything else?' }

    prompts.select.mockResolvedValueOnce('Name and email').mockResolvedValueOnce(OTHER)
    prompts.checkbox.mockResolvedValueOnce(['Owner', OTHER])
    prompts.input.mockResolvedValueOnce('A webhook').mockResolvedValueOnce('A shared inbox').mockResolvedValueOnce('  ')

    const call = await answer([fields, destination, notify, extra])

    expect(prompts.select).toHaveBeenNthCalledWith(1, {
      message: 'Which fields?',
      choices: [
        { name: 'Name and email', value: 'Name and email', description: 'The minimum' },
        { name: 'Something else (type it)', value: OTHER },
      ],
    })
    expect(prompts.checkbox).toHaveBeenCalledWith(expect.objectContaining({ message: 'Who gets notified?' }))
    expect(prompts.input).toHaveBeenLastCalledWith({ message: 'Anything else?' })
    expect(call).toMatchObject({
      agent_runner_id: 'run_1',
      agent_runner_session_id: 'session_1',
      body: { refId: 'ref_1', response: ['Name and email', 'A webhook', ['Owner', 'A shared inbox'], null] },
    })
  })

  test('sends the picked options of a multi-select question as they are', async () => {
    prompts.checkbox.mockResolvedValueOnce(['Owner', 'Team'])

    const call = await answer([
      { question: 'Who?', multiSelect: true, options: [{ label: 'Owner' }, { label: 'Team' }] },
    ])

    expect(call.body.response).toEqual([['Owner', 'Team']])
    expect(prompts.input).not.toHaveBeenCalled()
  })
})

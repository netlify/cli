import { Agent } from 'node:http'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  AgentRunNotFoundError,
  createRunsClient,
  findPendingInteraction,
} from '../../../../src/commands/agents/runs.js'
import type { AgentRunnerSession } from '../../../../src/commands/agents/types.js'
import type { NetlifyOptions } from '../../../../src/commands/types.js'

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<(url: string, init?: Record<string, unknown>) => Promise<Response>>(),
}))

vi.mock('node-fetch', () => ({ default: fetchMock }))

const session = (overrides: Partial<AgentRunnerSession> = {}): AgentRunnerSession => ({
  id: 'session_1',
  agent_runner_id: 'run_1',
  state: 'running',
  created_at: '2024-01-15T10:30:00.000Z',
  updated_at: '2024-01-15T10:30:00.000Z',
  prompt: 'Add a page',
  ...overrides,
})

const step = (title: string) => ({ title, category: 'run-command' })

const notFound = () => Object.assign(new Error('Not Found'), { status: 404 })

const createApi = () => ({
  basePath: 'https://api.example/api/v1',
  accessToken: 'token',
  getAgentRunner: vi.fn().mockResolvedValue({ id: 'run_1' }),
  getAgentRunnerSession: vi.fn(),
  listAgentRunnerSessions: vi.fn(),
})

const proxyAgent = new Agent()

const createClient = (api: ReturnType<typeof createApi>) =>
  createRunsClient({
    api: api as unknown as NetlifyOptions['api'],
    apiOpts: { userAgent: 'test', agent: proxyAgent } as NetlifyOptions['apiOpts'],
  })

const textResponse = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, ...init })

describe('runs client', () => {
  let api: ReturnType<typeof createApi>

  beforeEach(() => {
    api = createApi()
    fetchMock.mockReset()
  })

  describe('getRun', () => {
    test('turns a 404 into a clear error', async () => {
      api.getAgentRunner.mockRejectedValue(notFound())
      await expect(createClient(api).getRun('missing')).rejects.toThrow(new AgentRunNotFoundError('missing'))
    })

    test('passes other errors through', async () => {
      api.getAgentRunner.mockRejectedValue(new Error('boom'))
      await expect(createClient(api).getRun('run_1')).rejects.toThrow('boom')
    })
  })

  describe('getRunDiff', () => {
    test('follows the Link header across pages, and sends auth through the configured proxy', async () => {
      fetchMock
        .mockResolvedValueOnce(
          textResponse('page one\n', { headers: { Link: '<https://api.example/x?page=2>; rel="next"' } }),
        )
        .mockResolvedValueOnce(textResponse('page two\n'))

      expect(await createClient(api).getRunDiff('run_1')).toBe('page one\npage two\n')
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://api.example/api/v1/agent_runners/run_1/diff?page=1&per_page=100',
        'https://api.example/api/v1/agent_runners/run_1/diff?page=2&per_page=100',
      ])
      expect(fetchMock.mock.calls[0][1]).toMatchObject({
        agent: proxyAgent,
        headers: { Authorization: 'Bearer token', 'User-Agent': 'test' },
      })
    })

    test('uses the Total header when there is no Link header', async () => {
      fetchMock
        .mockResolvedValueOnce(textResponse('a', { headers: { Total: '150' } }))
        .mockResolvedValueOnce(textResponse('b', { headers: { Total: '150' } }))

      expect(await createClient(api).getRunDiff('run_1')).toBe('ab')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    test('returns an empty diff for a run without changes, and fails for an unknown run', async () => {
      fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status: 404 })))
      expect(await createClient(api).getRunDiff('run_1')).toBe('')

      api.getAgentRunner.mockRejectedValue(notFound())
      await expect(createClient(api).getRunDiff('missing')).rejects.toThrow('Agent run not found: missing')
    })

    test('surfaces API errors with their message', async () => {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }))
      await expect(createClient(api).getRunDiff('run_1')).rejects.toThrow('Forbidden')
    })
  })

  describe('getSessionDiff', () => {
    test('reads one session, and checks the session exists when there is no diff', async () => {
      fetchMock.mockResolvedValueOnce(textResponse('session diff'))
      expect(await createClient(api).getSessionDiff('run_1', 'session_1', 'result')).toBe('session diff')
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://api.example/api/v1/agent_runners/run_1/sessions/session_1/diff/result',
      )

      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 404 }))
      api.getAgentRunnerSession.mockResolvedValueOnce(session())
      expect(await createClient(api).getSessionDiff('run_1', 'session_1', 'cumulative')).toBe('')
      expect(api.getAgentRunnerSession).toHaveBeenCalledWith({
        agent_runner_id: 'run_1',
        agent_runner_session_id: 'session_1',
      })
    })
  })

  describe('sessions', () => {
    test('lists every page oldest first', async () => {
      const page = Array.from({ length: 100 }, (_, index) =>
        session({
          id: `s${index.toString()}`,
          created_at: `2024-01-15T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
        }),
      )
      api.listAgentRunnerSessions
        .mockResolvedValueOnce(page)
        .mockResolvedValueOnce([session({ id: 'oldest', created_at: '2023-01-01T00:00:00.000Z' })])

      const sessions = await createClient(api).listSessions('run_1')
      expect(sessions).toHaveLength(101)
      expect(sessions[0].id).toBe('oldest')
      expect(api.listAgentRunnerSessions).toHaveBeenNthCalledWith(2, {
        agent_runner_id: 'run_1',
        page: 2,
        per_page: 100,
      })
    })

    test('resolves the latest session with its steps, or a given one', async () => {
      api.listAgentRunnerSessions.mockResolvedValue([session({ id: 'latest' })])
      api.getAgentRunnerSession.mockImplementation(({ agent_runner_session_id }: { agent_runner_session_id: string }) =>
        Promise.resolve(session({ id: agent_runner_session_id, steps: [step('ls')] })),
      )
      const client = createClient(api)

      expect((await client.resolveSession('run_1')).id).toBe('latest')
      expect(api.listAgentRunnerSessions).toHaveBeenCalledWith({
        agent_runner_id: 'run_1',
        order_by: 'desc',
        per_page: 1,
      })
      expect((await client.resolveSession('run_1', 'other')).id).toBe('other')
    })

    test('fails clearly for a run without sessions', async () => {
      api.listAgentRunnerSessions.mockResolvedValue([])
      await expect(createClient(api).resolveSession('run_1')).rejects.toThrow('Agent run run_1 has no sessions yet')
    })
  })

  describe('followSession', () => {
    const follow = async (
      responses: AgentRunnerSession[],
      options: { printed?: number; answeredRefId?: string } = {},
    ) => {
      responses.forEach((response) => api.getAgentRunnerSession.mockResolvedValueOnce(response))
      const batches: string[][] = []
      const final = await createClient(api).followSession(
        'run_1',
        'session_1',
        (steps) => batches.push(steps.map((entry) => entry.title ?? '')),
        { intervalMs: 1, ...options },
      )
      return { final, batches }
    }

    test('emits only new steps and stops when the agent stops', async () => {
      const { final, batches } = await follow(
        [
          session({ steps: [step('a')] }),
          session({ steps: [step('a')] }),
          session({ steps: [step('a'), step('b'), step('c')] }),
          session({ state: 'done', steps: [step('a'), step('b'), step('c'), step('d')] }),
        ],
        { printed: 1 },
      )

      expect(batches).toEqual([['b', 'c'], ['d']])
      expect(final.state).toBe('done')
    })

    test('asks only for steps after the cursor, and prints everything again when the server resets', async () => {
      api.getAgentRunnerSession.mockResolvedValueOnce(
        session({ steps: [step('a'), step('b')], steps_cursor: { after_step_index: 1, after_step_digest: 'd1' } }),
      )
      fetchMock
        .mockResolvedValueOnce(
          textResponse(
            JSON.stringify(
              session({
                steps: [step('c')],
                steps_start_index: 2,
                steps_cursor: { after_step_index: 2, after_step_digest: 'd2' },
              }),
            ),
          ),
        )
        .mockResolvedValueOnce(
          textResponse(
            JSON.stringify(
              session({ state: 'done', steps: [step('x'), step('y')], steps_start_index: 0, steps_reset: true }),
            ),
          ),
        )
      const batches: [string[], number][] = []

      await createClient(api).followSession(
        'run_1',
        'session_1',
        (steps, _session, startIndex) => batches.push([steps.map((entry) => entry.title ?? ''), startIndex]),
        { intervalMs: 1 },
      )

      expect(batches).toEqual([
        [['a', 'b'], 0],
        [['c'], 2],
        [['x', 'y'], 0],
      ])
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://api.example/api/v1/agent_runners/run_1/sessions/session_1?after_step_index=1&after_step_digest=d1',
        'https://api.example/api/v1/agent_runners/run_1/sessions/session_1?after_step_index=2&after_step_digest=d2',
      ])
    })

    test('starts over when the log is reset', async () => {
      const { batches } = await follow([
        session({ steps: [step('a'), step('b')] }),
        session({ state: 'done', steps: [step('x')] }),
      ])

      expect(batches).toEqual([['a', 'b'], ['x']])
    })

    test.each(['await_input', 'interrupted', 'error', 'cancelled'] as const)('stops on %s', async (state) => {
      const { final } = await follow([session({ state })])
      expect(final.state).toBe(state)
    })

    test('keeps going while the session still shows the question that was just answered', async () => {
      const question = { type: 'question' as const, payload: [{ question: 'Which fields?' }] }
      const { final } = await follow(
        [
          session({ state: 'await_input', interactions: { ref_1: { ...question, status: 'pending' } } }),
          session({ state: 'await_input', interactions: { ref_1: { ...question, status: 'answered' } } }),
          session({ state: 'running' }),
          session({
            state: 'await_input',
            interactions: { ref_1: { ...question, status: 'answered' }, ref_2: { ...question, status: 'pending' } },
          }),
        ],
        { answeredRefId: 'ref_1' },
      )

      expect(final.state).toBe('await_input')
      expect(findPendingInteraction(final)?.refId).toBe('ref_2')
      expect(api.getAgentRunnerSession).toHaveBeenCalledTimes(4)
    })
  })
})

describe('findPendingInteraction', () => {
  test('returns the pending question with its questions', () => {
    const pending = findPendingInteraction(
      session({
        interactions: {
          done: { type: 'question', status: 'answered', payload: [{ question: 'Old' }] },
          open: { type: 'question', status: 'pending', payload: [{ question: 'New' }, { nope: true }] },
        },
      }),
    )

    expect(pending?.refId).toBe('open')
    expect(pending?.questions).toEqual([{ question: 'New' }])
  })

  test('returns no questions for other interaction types, and nothing when none is pending', () => {
    expect(
      findPendingInteraction(
        session({ interactions: { a: { type: 'authorization', status: 'pending', payload: {} } } }),
      )?.questions,
    ).toEqual([])
    expect(findPendingInteraction(session({ interactions: {} }))).toBeUndefined()
    expect(findPendingInteraction(session())).toBeUndefined()
  })
})

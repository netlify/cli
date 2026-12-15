import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('node-fetch', () => ({ default: fetchMock }))

import { fetchAgentRunnerOperationIds, formatDataKeys } from '../../../../src/commands/api/agent-runner-operations.js'
import type BaseCommand from '../../../../src/commands/base-command.js'

const command = {
  netlify: {
    api: { basePath: 'https://api.example.com/api/v1', accessToken: 'test-token' },
    apiOpts: { userAgent: 'netlify-cli/test' },
  },
} as unknown as BaseCommand

const respondWith = (status: number, body: unknown) => {
  fetchMock.mockResolvedValue({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) })
}

describe('fetchAgentRunnerOperationIds', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubEnv('NETLIFY_AGENT_RUNNER_SESSION_ID', 'session-1')
    vi.stubEnv('NETLIFY_FF_AGENT_RUNNER_API_OPERATIONS_LIST', '1')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('returns the operations the session token can reach', async () => {
    respondWith(200, { operations: ['getSite', 'listSites'] })

    expect(await fetchAgentRunnerOperationIds(command)).toEqual(new Set(['getSite', 'listSites']))
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/permissions/operations',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-token', 'User-Agent': 'netlify-cli/test' },
      }),
    )
  })

  test('does not call the API outside an agent run', async () => {
    vi.stubEnv('NETLIFY_AGENT_RUNNER_SESSION_ID', undefined)

    expect(await fetchAgentRunnerOperationIds(command)).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('does not call the API when the flag is off', async () => {
    vi.stubEnv('NETLIFY_FF_AGENT_RUNNER_API_OPERATIONS_LIST', undefined)

    expect(await fetchAgentRunnerOperationIds(command)).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('returns nothing when the token is not a session token', async () => {
    respondWith(404, { message: 'Not Found' })

    expect(await fetchAgentRunnerOperationIds(command)).toBeUndefined()
  })

  test('returns nothing when the response has no operations list', async () => {
    respondWith(200, { operations: 'getSite' })

    expect(await fetchAgentRunnerOperationIds(command)).toBeUndefined()
  })

  test('returns nothing when the request fails', async () => {
    fetchMock.mockRejectedValue(new Error('socket hang up'))

    expect(await fetchAgentRunnerOperationIds(command)).toBeUndefined()
  })
})

describe('formatDataKeys', () => {
  test('lists path and query keys, marks required ones, and adds the body key', () => {
    const method = {
      operationId: 'createEnvVars',
      parameters: {
        path: { account_id: { required: true } },
        query: { site_id: { required: false } },
        body: { env_vars: {} },
      },
    }

    expect(formatDataKeys(method)).toBe('account_id*, site_id, body')
  })

  test('marks the body key required when a body parameter is required', () => {
    const method = {
      operationId: 'updateSite',
      parameters: { path: {}, query: {}, body: { site: { required: true } } },
    }

    expect(formatDataKeys(method)).toBe('body*')
  })

  test('is empty for a method without parameters', () => {
    expect(formatDataKeys({ operationId: 'listSites', parameters: {} })).toBe('')
  })
})

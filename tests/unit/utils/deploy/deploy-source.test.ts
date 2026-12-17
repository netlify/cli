import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { getAgentRunnerCommitRefFields, getDeploySourceFields } from '../../../../src/utils/deploy/deploy-source.js'

beforeEach(() => {
  vi.stubEnv('NETLIFY_DEPLOY_SOURCE', undefined)
  vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', undefined)
  vi.stubEnv('NETLIFY_AGENT_RUNNER_SESSION_ID', undefined)
  vi.stubEnv('NETLIFY_AGENT_RUNNER_COMMIT_REF', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

test('defaults the deploy source to `cli`', () => {
  expect(getDeploySourceFields()).toEqual({ deploy_source: 'cli' })
})

test('honors NETLIFY_DEPLOY_SOURCE', () => {
  vi.stubEnv('NETLIFY_DEPLOY_SOURCE', 'agent_runner')

  expect(getDeploySourceFields()).toEqual({ deploy_source: 'agent_runner' })
})

test('forwards the agent runner ids', () => {
  vi.stubEnv('NETLIFY_DEPLOY_SOURCE', 'agent_runner')
  vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', 'runner-123')
  vi.stubEnv('NETLIFY_AGENT_RUNNER_SESSION_ID', 'session-456')

  expect(getDeploySourceFields()).toEqual({
    deploy_source: 'agent_runner',
    agent_runner_id: 'runner-123',
    agent_runner_session_id: 'session-456',
  })
})

test('omits the session id when only the runner id is set', () => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', 'runner-123')

  expect(getDeploySourceFields()).toEqual({ deploy_source: 'cli', agent_runner_id: 'runner-123' })
})

test('omits empty agent runner ids', () => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', '')
  vi.stubEnv('NETLIFY_AGENT_RUNNER_SESSION_ID', '')

  expect(getDeploySourceFields()).toEqual({ deploy_source: 'cli' })
})

const FULL_SHA = '0123456789abcdef0123456789abcdef01234567'

test('forwards a full commit SHA as the commit ref', () => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_COMMIT_REF', FULL_SHA)

  expect(getAgentRunnerCommitRefFields()).toEqual({ commit_ref: FULL_SHA })
})

test('lower-cases an upper-case commit SHA', () => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_COMMIT_REF', FULL_SHA.toUpperCase())

  expect(getAgentRunnerCommitRefFields()).toEqual({ commit_ref: FULL_SHA })
})

test.each([
  ['unset', undefined],
  ['empty', ''],
  ['a short SHA', '0123456'],
  ['a SHA that is too long', `${FULL_SHA}8`],
  ['a non-hex value', 'z'.repeat(40)],
  ['a SHA with surrounding whitespace', ` ${FULL_SHA}\n`],
  ['a branch name', 'main'],
])('omits the commit ref when it is %s', (_, value) => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_COMMIT_REF', value)

  expect(getAgentRunnerCommitRefFields()).toEqual({})
})

test('does not add the commit ref to the create deploy fields', () => {
  vi.stubEnv('NETLIFY_AGENT_RUNNER_COMMIT_REF', FULL_SHA)

  expect(getDeploySourceFields()).toEqual({ deploy_source: 'cli' })
})

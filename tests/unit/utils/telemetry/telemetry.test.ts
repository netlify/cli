import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { track } from '../../../../src/utils/telemetry/telemetry.js'
import { cliVersion } from '../../../../src/utils/telemetry/utils.js'
import execa from '../../../../src/utils/execa.js'

// ci-info reads the environment at import time, so it can't be driven with `vi.stubEnv`.
const ciInfo = vi.hoisted(() => ({ isCI: false, id: null as string | null, isPR: null as boolean | null }))
vi.mock('ci-info', () => ciInfo)

vi.mock('@netlify/dev-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@netlify/dev-utils')>()),
  getGlobalConfigStore: vi.fn(() =>
    Promise.resolve({ get: (key: string) => (key === 'telemetryDisabled' ? false : 'test-user-1') }),
  ),
}))

vi.mock('../../../../src/utils/execa.js', () => ({ default: vi.fn(() => ({ unref: vi.fn() })) }))

const AGENT_ENV_KEYS = [
  'NETLIFY_AGENT',
  'CODEX_CI',
  'CODEX_VERSION',
  'GEMINI_CLI',
  'COPILOT_CLI',
  'COPILOT_AGENT_SESSION_ID',
  'OPENCODE',
  'OPENCODE_TERMINAL',
  'AGENT_DISPLAY_OUT',
  'AGENT_CONTEXT_OUT',
  'OZ_RUN_ID',
  'WARP_RUN_ID',
  'AI_AGENT',
  'COPILOT_AGENT',
  'CURSOR_AGENT',
  'CLINE_ACTIVE',
  'AGENT',
  'CLAUDE_CODE_CHILD_SESSION',
]

const getTrackedProperties = (): Record<string, unknown> => {
  const { calls } = vi.mocked(execa).mock
  const [, [, optionsJson]] = calls[calls.length - 1] as [string, string[]]
  return (JSON.parse(optionsJson) as { data: { properties: Record<string, unknown> } }).data.properties
}

const getTrackedAgentProperties = () =>
  Object.fromEntries(
    Object.entries(getTrackedProperties()).filter(([key]) => key === 'agent' || key.startsWith('agent_')),
  )

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(ciInfo, { isCI: false, id: null, isPR: null })
  AGENT_ENV_KEYS.forEach((key) => vi.stubEnv(key, undefined))
  vi.stubEnv('NETLIFY_TELEMETRY_DISABLED', undefined)
  vi.stubEnv('DO_NOT_TRACK', undefined)
  vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('track', () => {
  test('tracks in CI', async () => {
    Object.assign(ciInfo, { isCI: true })

    await track('command', { command: 'status' })

    expect(execa).toHaveBeenCalledOnce()
  })

  test('adds the CI vendor and pull request status', async () => {
    Object.assign(ciInfo, { isCI: true, id: 'GITHUB_ACTIONS', isPR: true })

    await track('command', { command: 'status' })

    expect(getTrackedProperties()).toMatchObject({ ci_vendor: 'GITHUB_ACTIONS', ci_is_pr: true })
  })

  test('omits the CI vendor when CI is detected only generically', async () => {
    Object.assign(ciInfo, { isCI: true })

    await track('command', { command: 'status' })

    expect(getTrackedProperties()).not.toHaveProperty('ci_vendor')
    expect(getTrackedProperties()).not.toHaveProperty('ci_is_pr')
  })

  test('marks events from an agent runner', async () => {
    vi.stubEnv('NETLIFY_AGENT_RUNNER_ID', 'runner-1')

    await track('command', { command: 'api' })

    expect(getTrackedProperties()).toMatchObject({ is_agent_runner: true })
  })

  test('marks events outside an agent runner', async () => {
    await track('command', { command: 'api', is_agent_runner: true })

    expect(getTrackedProperties()).toMatchObject({ is_agent_runner: false })
  })

  test.each(['NETLIFY_TELEMETRY_DISABLED', 'DO_NOT_TRACK'])('does not track when %s is set', async (key) => {
    vi.stubEnv(key, '1')

    await track('command', { command: 'status' })

    expect(execa).not.toHaveBeenCalled()
  })

  test.each(['', '0', 'false'])('tracks when NETLIFY_TELEMETRY_DISABLED is %j', async (value) => {
    vi.stubEnv('NETLIFY_TELEMETRY_DISABLED', value)

    await track('command', { command: 'status' })

    expect(execa).toHaveBeenCalledOnce()
  })

  test('adds the driving agent alongside the existing properties', async () => {
    vi.stubEnv('AI_AGENT', 'claude-code')

    await track('command', { command: 'status' })

    expect(getTrackedProperties()).toMatchObject({ command: 'status', cliVersion })
    expect(getTrackedAgentProperties()).toEqual({ agent: 'claude', agent_source: 'AI_AGENT' })
  })

  test('adds no agent properties when no agent is detected', async () => {
    await track('command', { command: 'status' })

    expect(getTrackedAgentProperties()).toEqual({})
  })

  test('drops agent properties supplied by the caller', async () => {
    await track('command', {
      command: 'status',
      agent: 'spoofed',
      agent_source: 'spoofed',
      agent_version: 'spoofed',
      agent_markers: ['spoofed'],
      agent_other_value: 'spoofed',
    })

    expect(getTrackedAgentProperties()).toEqual({})
  })

  test('adds the agent version when the agent announces one', async () => {
    vi.stubEnv('AI_AGENT', 'claude-code_2-1-263_agent')

    await track('command', { command: 'status' })

    expect(getTrackedAgentProperties()).toEqual({
      agent: 'claude',
      agent_source: 'AI_AGENT',
      agent_version: '2.1.263',
    })
  })

  test('lists every matched agent when agents are nested', async () => {
    vi.stubEnv('AI_AGENT', 'claude-code')
    vi.stubEnv('CODEX_CI', '1')

    await track('command', { command: 'status' })

    expect(getTrackedAgentProperties()).toEqual({
      agent: 'codex',
      agent_source: 'CODEX_CI',
      agent_markers: ['codex', 'claude'],
    })
  })

  test('reports an unknown AI_AGENT value as other with its sanitized value', async () => {
    vi.stubEnv('AI_AGENT', 'some-new-tool')

    await track('command', { command: 'status' })

    expect(getTrackedAgentProperties()).toEqual({
      agent: 'other',
      agent_source: 'AI_AGENT',
      agent_other_value: 'some-new-tool',
    })
  })
})

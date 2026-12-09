import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../../../../src/utils/telemetry/report-error.js', () => ({
  reportError: vi.fn().mockResolvedValue(undefined),
}))

import { apiCommand } from '../../../../src/commands/api/api.js'
import type BaseCommand from '../../../../src/commands/base-command.js'

const getSite = vi.fn()
const command = { netlify: { api: { getSite } } } as unknown as BaseCommand

const readLoggedCalls = (logPath: string): unknown[] =>
  readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown)

describe('apiCommand agent runner call log', () => {
  let logDir: string
  let logPath: string

  beforeEach(() => {
    getSite.mockReset()
    logDir = mkdtempSync(join(tmpdir(), 'cli-api-call-log-'))
    logPath = join(logDir, 'calls.jsonl')
    vi.stubEnv('NETLIFY_AGENT_RUNNER_CLI_LOG', logPath)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(logDir, { recursive: true, force: true })
  })

  test('appends one line per call with the operation and its status', async () => {
    getSite.mockResolvedValueOnce({ id: 'site-1' }).mockRejectedValueOnce(new Error('Not Found'))

    await apiCommand('getSite', { data: '{"site_id":"site-1"}' }, command)
    await expect(apiCommand('getSite', { data: '{"site_id":"site-2"}' }, command)).rejects.toThrow('Not Found')

    expect(readLoggedCalls(logPath)).toEqual([
      { operation: 'getSite', status: 'success' },
      { operation: 'getSite', status: 'error' },
    ])
  })

  test('logs an operation that is not an API method as unknown, never the typed name', async () => {
    await expect(apiCommand('deleteEverything', {}, command)).rejects.toThrow('not a valid api method')

    expect(readLoggedCalls(logPath)).toEqual([{ operation: 'unknown', status: 'error' }])
    expect(readFileSync(logPath, 'utf8')).not.toContain('deleteEverything')
  })

  test('logs malformed --data as an error without writing the payload', async () => {
    await expect(apiCommand('getSite', { data: 'site_id=secret-site' }, command)).rejects.toThrow(/--data/)

    expect(readLoggedCalls(logPath)).toEqual([{ operation: 'getSite', status: 'error' }])
    expect(readFileSync(logPath, 'utf8')).not.toContain('secret-site')
  })

  test('writes nothing when the variable is not set', async () => {
    vi.stubEnv('NETLIFY_AGENT_RUNNER_CLI_LOG', '')
    getSite.mockResolvedValue({ id: 'site-1' })

    await apiCommand('getSite', {}, command)

    expect(existsSync(logPath)).toBe(false)
  })

  test('still succeeds when the log cannot be written', async () => {
    vi.stubEnv('NETLIFY_AGENT_RUNNER_CLI_LOG', join(logDir, 'missing-dir', 'calls.jsonl'))
    getSite.mockResolvedValue({ id: 'site-1' })

    await expect(apiCommand('getSite', {}, command)).resolves.toBeUndefined()
  })
})

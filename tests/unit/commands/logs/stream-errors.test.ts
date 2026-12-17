import { beforeEach, describe, expect, test, vi } from 'vitest'

import { streamEdgeFunctions } from '../../../../src/commands/logs/sources/edge-functions.js'
import { streamFunctions } from '../../../../src/commands/logs/sources/functions.js'
import { getWebSocket } from '../../../../src/utils/websockets/index.js'

vi.mock('../../../../src/utils/websockets/index.js', () => ({
  getWebSocket: vi.fn(),
}))

const errorMessage = JSON.stringify({
  type: 'error',
  ts: 0,
  message: 'You do not have permissions to view logs for this resource',
  status: 401,
})
const logLine = JSON.stringify({ type: 'line', ts: 1700000000000, level: 'info', message: 'hello' })

describe('log stream messages', () => {
  let send: (data: string) => void

  beforeEach(() => {
    vi.mocked(getWebSocket).mockReturnValue({
      on: (event: string, callback: (data: string) => void) => {
        if (event === 'message') {
          send = callback
        }
      },
      close: vi.fn(),
    } as unknown as ReturnType<typeof getWebSocket>)
  })

  test('edge functions: reports an error message as an error, not as a log entry', () => {
    const onEntry = vi.fn()
    const onError = vi.fn()
    streamEdgeFunctions('site-id', 'deploy-id', 'token', [], onEntry, onError)

    send(errorMessage)

    expect(onEntry).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(
      new Error('Could not stream edge function logs: You do not have permissions to view logs for this resource'),
    )
  })

  test('edge functions: passes a log line to onEntry', () => {
    const onEntry = vi.fn()
    const onError = vi.fn()
    streamEdgeFunctions('site-id', 'deploy-id', 'token', [], onEntry, onError)

    send(logLine)

    expect(onError).not.toHaveBeenCalled()
    expect(onEntry).toHaveBeenCalledWith(expect.objectContaining({ source: 'edge-function', message: 'hello' }))
  })

  test('functions: reports an error message as an error with the function name', () => {
    const onEntry = vi.fn()
    const onError = vi.fn()
    streamFunctions(
      [{ n: 'cool-function', a: 'account', oid: 'function-id' }],
      'site-id',
      'token',
      onEntry,
      undefined,
      onError,
    )

    send(errorMessage)

    expect(onEntry).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(
      new Error(
        'Could not stream logs for function cool-function: You do not have permissions to view logs for this resource',
      ),
    )
  })

  test('functions: passes a log line to onEntry', () => {
    const onEntry = vi.fn()
    const onError = vi.fn()
    streamFunctions(
      [{ n: 'cool-function', a: 'account', oid: 'function-id' }],
      'site-id',
      'token',
      onEntry,
      undefined,
      onError,
    )

    send(logLine)

    expect(onError).not.toHaveBeenCalled()
    expect(onEntry).toHaveBeenCalledWith(expect.objectContaining({ source: 'function', name: 'cool-function' }))
  })
})

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openBrowser: vi.fn(),
}))

vi.mock('../../../../src/utils/open-browser.js', () => ({ default: mocks.openBrowser }))
vi.mock('../../../../src/lib/spinner.js', () => ({
  startSpinner: vi.fn(() => ({})),
  stopSpinner: vi.fn(),
}))

import type BaseCommand from '../../../../src/commands/base-command.js'
import { connectorsConnect } from '../../../../src/commands/connectors/connectors-connect.js'

const command = {
  authenticate: vi.fn(),
  netlify: {
    api: { accessToken: 'token', host: 'api.netlify.com' },
    apiOpts: { userAgent: 'test-agent' },
    site: { id: 'site_id' },
    siteInfo: { name: 'site-name' },
  },
} as unknown as BaseCommand

const url = 'https://app.netlify.com/projects/site-name/connections?connector=resend&surface=runtime&source=cli'

const connectionsResponse = (liveAppConnected: boolean) =>
  new Response(
    JSON.stringify({
      connections: [
        {
          service: 'resend',
          name: 'Resend',
          surfaces: [
            { name: 'agent', connected: true },
            { name: 'runtime', connected: liveAppConnected },
          ],
        },
      ],
    }),
  )

describe('connectorsConnect', () => {
  let stdoutOutput: string[]
  const originalWrite = process.stdout.write.bind(process.stdout)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubEnv('NETLIFY_WEB_UI', undefined)
    stdoutOutput = []
    process.stdout.write = vi.fn((chunk: string) => {
      stdoutOutput.push(chunk)
      return true
    })
  })

  afterEach(() => {
    process.stdout.write = originalWrite
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  test('opens the Connectors page, then waits until the surface is connected', async () => {
    mocks.openBrowser.mockResolvedValue(true)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(connectionsResponse(false))
      .mockResolvedValueOnce(connectionsResponse(false))
      .mockImplementation(() => Promise.resolve(connectionsResponse(true)))
    vi.stubGlobal('fetch', fetchMock)

    const connecting = connectorsConnect('resend', { surface: 'runtime' }, command)
    await vi.advanceTimersByTimeAsync(10_000)
    await connecting

    expect(mocks.openBrowser).toHaveBeenCalledWith(expect.objectContaining({ url }))
    expect(fetchMock.mock.calls.length).toBeGreaterThan(2)
    const output = stdoutOutput.join('')
    expect(output).toContain(`> ${url}`)
    expect(output).toContain('Resend to the live app of site-name')
  })
})

import { Agent } from 'node:http'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  openBrowser: vi.fn(),
}))

vi.mock('node-fetch', () => ({ default: mocks.fetch }))
vi.mock('../../../../src/utils/open-browser.js', () => ({ default: mocks.openBrowser }))
vi.mock('../../../../src/lib/spinner.js', () => ({
  startSpinner: vi.fn(() => ({})),
  stopSpinner: vi.fn(),
}))

import type BaseCommand from '../../../../src/commands/base-command.js'
import { connectorsConnect } from '../../../../src/commands/connectors/connectors-connect.js'

const proxyAgent = new Agent()

const command = {
  authenticate: vi.fn(),
  netlify: {
    api: { accessToken: 'token', basePath: 'https://api.example/api/v1' },
    apiOpts: { userAgent: 'test-agent', agent: proxyAgent },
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
    mocks.fetch.mockReset()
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
    vi.unstubAllEnvs()
  })

  test('opens the Connectors page, then waits until the surface is connected', async () => {
    mocks.openBrowser.mockResolvedValue(true)
    mocks.fetch
      .mockResolvedValueOnce(connectionsResponse(false))
      .mockResolvedValueOnce(connectionsResponse(false))
      .mockImplementation(() => Promise.resolve(connectionsResponse(true)))

    const connecting = connectorsConnect('resend', { surface: 'runtime' }, command)
    await vi.advanceTimersByTimeAsync(10_000)
    await connecting

    expect(mocks.openBrowser).toHaveBeenCalledWith(expect.objectContaining({ url }))
    expect(mocks.fetch.mock.calls.length).toBeGreaterThan(2)
    const output = stdoutOutput.join('')
    expect(output).toContain(`> ${url}`)
    expect(output).toContain('Resend to the live app of site-name')
  })

  test('sends its requests through the configured proxy', async () => {
    mocks.fetch.mockResolvedValue(connectionsResponse(false))

    await connectorsConnect('resend', { surface: 'runtime', check: true }, command)

    expect(mocks.fetch.mock.calls).toEqual([
      [
        'https://api.example/api/v1/sites/site_id/connections',
        {
          agent: proxyAgent,
          method: 'GET',
          headers: { Authorization: 'Bearer token', 'User-Agent': 'test-agent' },
        },
      ],
    ])
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchServerHistoricalLogs, streamServer } from '../../../../src/commands/logs/sources/server.js'
import type { LogEntry } from '../../../../src/commands/logs/log-api.js'

const API_BASE = 'https://api.example.test/api/v1'
const SITE_ID = 'site-1'
const ACCESS_TOKEN = 'token-1'
const BRANCHES = ['main', '__nf-no-branch-production-traffic']
const POLL_INTERVAL_MS = 2_000
const LOOK_BACK_MS = 10_000

interface ServerLogLine {
  timestamp: number
  severity: string
  body: string
  actor_id: string
}

const line = (timestamp: number, body: string, overrides: Partial<ServerLogLine> = {}): ServerLogLine => ({
  timestamp,
  severity: 'info',
  body,
  actor_id: 'actor-1',
  ...overrides,
})

const page = (logs: ServerLogLine[], hasNextPage = false, nextCursor?: string) =>
  new Response(JSON.stringify({ logs, page: 1, has_next_page: hasNextPage, next_cursor: nextCursor }), {
    status: 200,
  })

const fetchMock = vi.fn<typeof fetch>()
const requestedUrls = () => fetchMock.mock.calls.map(([input]) => new URL(input as string))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('fetchServerHistoricalLogs', () => {
  const from = 1_000_000
  const to = 2_000_000

  it('requests the window from the site observability endpoint with the access token', async () => {
    fetchMock.mockResolvedValueOnce(page([]))

    await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    const [url] = requestedUrls()
    expect(url.pathname).toBe(`/api/v1/sites/${SITE_ID}/observability/server/logs`)
    expect(url.searchParams.get('from_ts')).toBe(String(from))
    expect(url.searchParams.get('to_ts')).toBe(String(to))
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: `Bearer ${ACCESS_TOKEN}` })
    expect(url.searchParams.getAll('branch')).toEqual(BRANCHES)
    expect(url.searchParams.has('deploy_id')).toBe(false)
  })

  it('asks the API for one deploy, on any branch', async () => {
    fetchMock.mockResolvedValueOnce(page([]))

    await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: [],
      deployId: 'deploy-1',
      from,
      to,
    })

    const [url] = requestedUrls()
    expect(url.searchParams.get('deploy_id')).toBe('deploy-1')
    expect(url.searchParams.has('branch')).toBe(false)
  })

  it.each([
    { levels: ['error'], severity: 'error' },
    { levels: ['warn', 'fatal'], severity: null },
    { levels: ['error', 'warn'], severity: null },
    { levels: ['fatal'], severity: null },
    { levels: undefined, severity: null },
  ])('asks the API for severity $severity when the levels are $levels', async ({ levels, severity }) => {
    fetchMock.mockResolvedValueOnce(page([]))

    await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
      levels,
    })

    expect(requestedUrls()[0].searchParams.get('severity')).toBe(severity)
  })

  it('maps each line to a server entry named after the short form of its instance ID', async () => {
    fetchMock.mockResolvedValueOnce(
      page([line(from + 1, 'boom', { severity: 'error', actor_id: 'b7763a51-36a1-4839-9827-a265fa5af79c' })]),
    )

    const { entries } = await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    expect(entries).toEqual<LogEntry[]>([
      { source: 'server', name: 'b7763a51', ts: from + 1, level: 'ERROR', message: 'boom' },
    ])
  })

  it('follows next_cursor until the last page', async () => {
    fetchMock
      .mockResolvedValueOnce(page([line(from + 3, 'third')], true, 'after-third'))
      .mockResolvedValueOnce(page([line(from + 2, 'second')], true, 'after-second'))
      .mockResolvedValueOnce(page([line(from + 1, 'first')]))

    const { entries, truncated } = await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    expect(requestedUrls().map((url) => url.searchParams.get('cursor'))).toEqual([null, 'after-third', 'after-second'])
    expect(requestedUrls().every((url) => !url.searchParams.has('page'))).toBe(true)
    expect(entries.map((entry) => entry.message)).toEqual(['first', 'second', 'third'])
    expect(truncated).toBe(false)
  })

  it('pages by number when the API sends no cursor', async () => {
    fetchMock
      .mockResolvedValueOnce(page([line(from + 3, 'third')], true))
      .mockResolvedValueOnce(page([line(from + 2, 'second')], true))
      .mockResolvedValueOnce(page([line(from + 1, 'first')]))

    const { entries, truncated } = await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    expect(requestedUrls().map((url) => url.searchParams.get('page'))).toEqual([null, '2', '3'])
    expect(entries.map((entry) => entry.message)).toEqual(['first', 'second', 'third'])
    expect(truncated).toBe(false)
  })

  it('keeps lines from the same millisecond in the order they were written', async () => {
    fetchMock.mockResolvedValueOnce(page([line(from + 1, 'written second'), line(from + 1, 'written first')]))

    const { entries } = await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    expect(entries.map((entry) => entry.message)).toEqual(['written first', 'written second'])
  })

  it('stops paging after 10,000 lines back with every line of the pages it read, and says so', async () => {
    const perPage = 500
    const maxPages = 1 + 10_000 / perPage
    let served = 0
    fetchMock.mockImplementation(() => {
      const pageIndex = served++
      const logs = Array.from({ length: perPage }, (_, i) => {
        const n = pageIndex * perPage + i
        return line(to - n, `line ${n.toString()}`)
      })
      return Promise.resolve(page(logs, true, `after-page-${(pageIndex + 1).toString()}`))
    })

    const { entries, truncated } = await fetchServerHistoricalLogs({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      from,
      to,
    })

    expect(requestedUrls().map((url) => url.searchParams.get('cursor'))).toEqual([
      null,
      ...Array.from({ length: maxPages - 1 }, (_, i) => `after-page-${(i + 1).toString()}`),
    ])
    const read = maxPages * perPage
    // Oldest first, with no line missing or repeated, across every page boundary.
    expect(entries.map((entry) => entry.message)).toEqual(
      Array.from({ length: read }, (_, i) => `line ${(read - 1 - i).toString()}`),
    )
    expect(truncated).toBe(true)
  })

  it('throws with the status when the API rejects the request', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403, statusText: 'Forbidden' }))

    await expect(
      fetchServerHistoricalLogs({
        apiBase: API_BASE,
        siteId: SITE_ID,
        accessToken: ACCESS_TOKEN,
        branches: BRANCHES,
        from,
        to,
      }),
    ).rejects.toThrow('Failed to fetch server logs: 403 Forbidden')
  })
})

describe('streamServer', () => {
  const start = 5_000_000

  beforeEach(() => {
    vi.useFakeTimers({ now: start })
  })

  it('first polls the look-back window up to now', async () => {
    fetchMock.mockResolvedValue(page([]))

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    stop()

    const [url] = requestedUrls()
    expect(url.searchParams.get('from_ts')).toBe(String(start - LOOK_BACK_MS))
    expect(url.searchParams.get('to_ts')).toBe(String(start))
  })

  it('asks the API for the requested severity on every poll', async () => {
    fetchMock.mockResolvedValue(page([]))

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      levels: ['error'],
      onEntry: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(requestedUrls().map((url) => url.searchParams.get('severity'))).toEqual(['error', 'error'])
  })

  it('asks the API for the branches on every poll', async () => {
    fetchMock.mockResolvedValue(page([]))

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: ['feature'],
      onEntry: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(requestedUrls().map((url) => url.searchParams.getAll('branch'))).toEqual([['feature'], ['feature']])
  })

  it('emits each line once, oldest first, across overlapping polls', async () => {
    fetchMock
      .mockResolvedValueOnce(page([line(start - 1, 'b'), line(start - 2, 'a')]))
      .mockResolvedValueOnce(page([line(start + 1, 'c'), line(start - 1, 'b')]))
    const onEntry = vi.fn<(entry: LogEntry) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(onEntry.mock.calls.map(([entry]) => entry.message)).toEqual(['a', 'b', 'c'])
  })

  it('emits lines from the same millisecond in the order they were written', async () => {
    fetchMock.mockResolvedValueOnce(page([line(start, 'written second'), line(start, 'written first')]))
    const onEntry = vi.fn<(entry: LogEntry) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry,
    })
    await vi.advanceTimersByTimeAsync(0)
    stop()

    expect(onEntry.mock.calls.map(([entry]) => entry.message)).toEqual(['written first', 'written second'])
  })

  it('looks back from the newest line it has seen', async () => {
    const newest = start + 500
    fetchMock.mockResolvedValueOnce(page([line(newest, 'latest')])).mockResolvedValue(page([]))

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(requestedUrls()[1].searchParams.get('from_ts')).toBe(String(newest - LOOK_BACK_MS))
  })

  it('emits a repeated identical line as often as the API returns it', async () => {
    fetchMock
      .mockResolvedValueOnce(page([line(start - 1, 'same')]))
      .mockResolvedValueOnce(page([line(start - 1, 'same'), line(start - 1, 'same')]))
    const onEntry = vi.fn<(entry: LogEntry) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(onEntry).toHaveBeenCalledTimes(2)
  })

  it('reports the first of consecutive failed polls, and again after a recovery', async () => {
    const failure = () => new Response('', { status: 502, statusText: 'Bad Gateway' })
    fetchMock
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(failure())
    const onError = vi.fn<(error: Error) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
      onError,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)
    stop()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError.mock.calls[0][0].message).toBe('Failed to fetch server logs: 502 Bad Gateway')
  })

  it('reports the first of consecutive truncated polls, and again after a complete one', async () => {
    const maxPages = 1 + 10_000 / 500
    const truncatedPoll = () => {
      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        fetchMock.mockResolvedValueOnce(page([line(start, `line ${String(pageNumber)}`)], true))
      }
    }
    truncatedPoll()
    truncatedPoll()
    fetchMock.mockResolvedValueOnce(page([]))
    truncatedPoll()
    const onError = vi.fn<(error: Error) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
      onError,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)
    stop()

    expect(fetchMock).toHaveBeenCalledTimes(maxPages * 3 + 1)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError.mock.calls[0][0].message).toBe(
      'Server logs are arriving faster than they can be shown, so some lines were skipped.',
    )
  })

  it('keeps polling after a failed request', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 502, statusText: 'Bad Gateway' }))
      .mockResolvedValueOnce(page([line(start, 'recovered')]))
    const onEntry = vi.fn<(entry: LogEntry) => void>()

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    stop()

    expect(onEntry.mock.calls.map(([entry]) => entry.message)).toEqual(['recovered'])
  })

  it.each([401, 403, 404])('stops and reports when the API answers %i', async (status) => {
    fetchMock.mockResolvedValue(new Response('', { status }))
    const onError = vi.fn<(error: Error) => void>()

    streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
      onError,
    })
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledOnce()
    expect(onError.mock.calls[0][0].message).toContain(`Failed to fetch server logs: ${String(status)}`)
  })

  it('stops polling once stopped', async () => {
    fetchMock.mockResolvedValue(page([]))

    const stop = streamServer({
      apiBase: API_BASE,
      siteId: SITE_ID,
      accessToken: ACCESS_TOKEN,
      branches: BRANCHES,
      onEntry: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    stop()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

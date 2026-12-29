import { Buffer } from 'buffer'
import { randomBytes, timingSafeEqual } from 'crypto'
import http from 'http'
import https from 'https'
import type { AddressInfo } from 'net'
import { pipeline } from 'stream'

// Which of the four slots a connector's SDK uses is the gateway's business:
// swapping the nonce wherever it appears keeps that knowledge out of here.
interface SwappedRequest {
  headers: http.OutgoingHttpHeaders
  search: string
}

// Hop-by-hop headers are this connection's, not the next one's.
const HOP_BY_HOP = [
  'connection',
  'proxy-connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]

const droppedHeaders = (headers: http.IncomingHttpHeaders, ...also: string[]): Set<string> => {
  const dropped = new Set([...HOP_BY_HOP, ...also])

  const nominated = headers.connection
  for (const name of (Array.isArray(nominated) ? nominated.join(',') : (nominated ?? '')).split(',')) {
    if (name.trim() !== '') {
      dropped.add(name.trim().toLowerCase())
    }
  }

  return dropped
}

// Browsers send these on every request. Node's own fetch sends sec-fetch-mode
// and nothing else here, so that one cannot be part of the test.
const BROWSER_HEADERS = ['origin', 'sec-fetch-site', 'sec-fetch-dest']

const matches = (value: string, nonce: string): boolean => {
  const left = Buffer.from(value)
  const right = Buffer.from(nonce)

  return left.length === right.length && timingSafeEqual(left, right)
}

const scheme = (value: string, name: string): string | null =>
  value.slice(0, name.length + 1).toLowerCase() === `${name.toLowerCase()} ` ? value.slice(name.length + 1) : null

const basicHalves = (credentials: string): [string, string] | null => {
  const decoded = Buffer.from(credentials, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')

  return separator === -1 ? null : [decoded.slice(0, separator), decoded.slice(separator + 1)]
}

const basicCarries = (credentials: string, nonce: string): boolean => {
  const halves = basicHalves(credentials)

  return halves !== null && (matches(halves[0], nonce) || matches(halves[1], nonce))
}

const swapBasic = (credentials: string, nonce: string, token: string): string => {
  const [user, password] = basicHalves(credentials) ?? ['', '']

  const swapped = `${matches(user, nonce) ? token : user}:${matches(password, nonce) ? token : password}`

  return `Basic ${Buffer.from(swapped).toString('base64')}`
}

// The token is resolved only once something carries the nonce, so a caller
// without it cannot make this process mint one.
const swapCredential = async (
  req: http.IncomingMessage,
  nonce: string,
  gatewayToken: () => Promise<string>,
): Promise<SwappedRequest | null> => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const headers: http.OutgoingHttpHeaders = {}
  const dropped = droppedHeaders(req.headers, 'host')
  const pending: (() => Promise<void>)[] = []
  let found = false

  for (const [name, value] of Object.entries(req.headers)) {
    if (dropped.has(name) || value === undefined) {
      continue
    }

    const raw = Array.isArray(value) ? value.join(', ') : value

    if (name === 'authorization') {
      const bearer = scheme(raw, 'Bearer')
      if (bearer !== null && matches(bearer, nonce)) {
        found = true
        pending.push(async () => {
          headers[name] = `Bearer ${await gatewayToken()}`
        })
        continue
      }

      const basic = scheme(raw, 'Basic')
      if (basic !== null && basicCarries(basic, nonce)) {
        found = true
        pending.push(async () => {
          headers[name] = swapBasic(basic, nonce, await gatewayToken())
        })
        continue
      }
    }

    if (matches(raw, nonce)) {
      found = true
      pending.push(async () => {
        headers[name] = await gatewayToken()
      })
      continue
    }

    headers[name] = raw
  }

  // Rebuilt pair by pair: `set` would drop a parameter's other values and
  // reorder the query the caller sent.
  const query = [...url.searchParams.entries()]
  for (const [index, [, value]] of query.entries()) {
    if (!matches(value, nonce)) {
      continue
    }

    found = true
    pending.push(async () => {
      query[index] = [query[index][0], await gatewayToken()]
    })
  }

  if (!found) {
    return null
  }

  for (const apply of pending) {
    await apply()
  }

  const search = new URLSearchParams(query).toString()

  return { headers, search: search === '' ? '' : `?${search}` }
}

// Concatenated rather than resolved against the base: an absolute path would
// override it, and the gateway token must reach no other origin. Normalization
// can still climb out of the base path, so the result is checked.
const resolveTarget = (base: URL, requested: string): URL | null => {
  const [path = ''] = requested.split('?')

  let target: URL
  try {
    target = new URL(base.toString() + path.replace(/^\/+/, ''))
  } catch {
    return null
  }

  return target.origin === base.origin && target.pathname.startsWith(base.pathname) ? target : null
}

const memoized = (token: () => Promise<string>): (() => Promise<string>) => {
  let pending: Promise<string> | undefined

  return () => (pending ??= token())
}

export interface LocalGateway {
  nonce: string
  url: URL
  close: () => void
}

// The gateway token stays in this process: what user code holds is a nonce
// that works nowhere else.
export const startLocalGateway = async ({
  gatewayURL,
  token,
}: {
  gatewayURL: string
  token: () => Promise<string>
}): Promise<LocalGateway> => {
  const nonce = randomBytes(32).toString('base64url')
  const base = new URL(gatewayURL)

  const fail = (res: http.ServerResponse, status: number) => {
    if (res.headersSent) {
      res.destroy()
      return
    }

    res.writeHead(status).end()
  }

  // pipeline tears both streams down on an abort; the status is already sent
  // by then, so there is nothing left to report.
  const discard = () => undefined

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        // A page in the developer's browser can reach loopback. A no-cors GET
        // need not carry Origin, so the fetch metadata is checked too; no
        // server-side SDK sends any of these.
        if (BROWSER_HEADERS.some((name) => req.headers[name] !== undefined)) {
          fail(res, 403)
          return
        }

        const swapped = await swapCredential(req, nonce, memoized(token))
        if (swapped === null) {
          fail(res, 401)
          return
        }

        const target = resolveTarget(base, req.url ?? '/')
        if (target === null) {
          fail(res, 400)
          return
        }
        target.search = swapped.search

        const upstream = (target.protocol === 'http:' ? http : https).request(
          target,
          { method: req.method, headers: swapped.headers },
          (answer) => {
            const dropped = droppedHeaders(answer.headers)
            const forwarded = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !dropped.has(name)))

            res.writeHead(answer.statusCode ?? 502, forwarded)
            pipeline(answer, res, discard)
          },
        )

        upstream.on('error', () => {
          fail(res, 502)
        })

        pipeline(req, upstream, discard)

        // close() stops new connections; a request already waiting on the
        // gateway would otherwise hold the process open.
        res.on('close', () => {
          if (!res.writableEnded) {
            upstream.destroy()
          }
        })
      } catch {
        fail(res, 500)
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    // Loopback only: the dev server itself binds every interface, and this
    // listener answers with a project's third-party credentials.
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const { address, port } = server.address() as AddressInfo

  return {
    nonce,
    url: new URL(`http://${address}:${port.toString()}/`),
    close: () => {
      server.close()
    },
  }
}

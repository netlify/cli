import { Buffer } from 'buffer'
import { mkdtemp, readFile, rm } from 'fs/promises'
import http from 'http'
import https from 'https'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'

import execa from 'execa'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { startLocalGateway, type LocalGateway } from '../../../../src/lib/connections/local-gateway.js'

const TOKEN = 'the-gateway-token'

interface Seen {
  authorization?: string
  apiKey?: string
  private?: string
  url?: string
}

const startTLSUpstream = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nf-connections-'))
  await execa('openssl', [
    'req',
    '-x509',
    '-out',
    join(dir, 'cert.pem'),
    '-keyout',
    join(dir, 'key.pem'),
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-sha256',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
  ])

  const [cert, key] = await Promise.all([
    readFile(join(dir, 'cert.pem'), 'utf-8'),
    readFile(join(dir, 'key.pem'), 'utf-8'),
  ])

  const seen: Seen = {}
  const server = https.createServer({ cert, key }, (req, res) => {
    seen.authorization = req.headers.authorization
    seen.url = req.url
    res.writeHead(200).end('ok')
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })

  const { port } = server.address() as AddressInfo

  return {
    seen,
    agent: new https.Agent({ ca: cert }),
    url: `https://127.0.0.1:${port.toString()}/runtime/`,
    close: () => {
      server.close()
      void rm(dir, { force: true, recursive: true })
    },
  }
}

describe('startLocalGateway', () => {
  let upstream: http.Server
  let gateway: LocalGateway
  let seen: Seen

  beforeEach(async () => {
    seen = {}
    upstream = http.createServer((req, res) => {
      seen = {
        authorization: req.headers.authorization,
        apiKey: req.headers['x-goog-api-key'] as string | undefined,
        private: req.headers['x-private'] as string | undefined,
        url: req.url,
      }
      res.writeHead(200).end('ok')
    })
    await new Promise<void>((resolve) => {
      upstream.listen(0, '127.0.0.1', resolve)
    })

    gateway = await startLocalGateway({
      gatewayURL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port.toString()}/runtime/`,
      token: () => Promise.resolve(TOKEN),
    })
  })

  afterEach(() => {
    gateway.close()
    upstream.close()
  })

  const call = async (path: string, init?: http.RequestOptions & { headers?: Record<string, string> }) =>
    fetch(new URL(path, gateway.url), { headers: init?.headers })

  test('swaps a bearer nonce for the gateway token', async () => {
    const response = await call('resend/emails', { headers: { authorization: `Bearer ${gateway.nonce}` } })

    expect(response.status).toBe(200)
    expect(seen.authorization).toBe(`Bearer ${TOKEN}`)
    expect(seen.url).toBe('/runtime/resend/emails')
  })

  test('swaps a nonce sent in a connector-specific header', async () => {
    await call('googlemaps/places', { headers: { 'x-goog-api-key': gateway.nonce } })

    expect(seen.apiKey).toBe(TOKEN)
  })

  test('swaps a nonce sent as a query parameter', async () => {
    await call('vendor/thing?api_key=' + gateway.nonce, { headers: {} })

    expect(seen.url).toBe(`/runtime/vendor/thing?api_key=${TOKEN}`)
  })

  test('swaps a nonce sent as the basic password', async () => {
    const basic = Buffer.from(`:${gateway.nonce}`).toString('base64')

    await call('vendor/thing', { headers: { authorization: `Basic ${basic}` } })

    expect(Buffer.from((seen.authorization ?? '').slice('Basic '.length), 'base64').toString()).toBe(`:${TOKEN}`)
  })

  test('keeps every value of a repeated query parameter', async () => {
    await call(`vendor/thing?a=x&a=${gateway.nonce}`, { headers: {} })

    expect(seen.url).toBe(`/runtime/vendor/thing?a=x&a=${TOKEN}`)
  })

  test('drops a header the Connection header nominates', async () => {
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          host: gateway.url.hostname,
          port: gateway.url.port,
          path: '/resend/emails',
          headers: {
            authorization: `Bearer ${gateway.nonce}`,
            connection: 'x-private',
            'x-private': 'leaked',
          },
        },
        (res) => {
          res.resume()
          res.on('end', resolve)
        },
      )
      req.end()
    })

    expect(seen.authorization).toBe(`Bearer ${TOKEN}`)
    expect(seen.private).toBeUndefined()
  })

  test('refuses a request that does not carry the nonce', async () => {
    const response = await call('resend/emails', { headers: { authorization: 'Bearer guessed' } })

    expect(response.status).toBe(401)
    expect(seen.authorization).toBeUndefined()
  })

  test('refuses a request from a page in the browser', async () => {
    const response = await call('resend/emails', {
      headers: { authorization: `Bearer ${gateway.nonce}`, origin: 'http://localhost:8888' },
    })

    expect(response.status).toBe(403)
    expect(seen.authorization).toBeUndefined()
  })

  test('refuses a no-cors browser request that omits Origin', async () => {
    const response = await call(`resend/emails?api_key=${gateway.nonce}`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty' },
    })

    expect(response.status).toBe(403)
    expect(seen.url).toBeUndefined()
  })

  test('refuses to send the token to another origin', async () => {
    const elsewhere = http.createServer((_req, res) => {
      res.writeHead(200).end()
    })
    await new Promise<void>((resolve) => {
      elsewhere.listen(0, '127.0.0.1', resolve)
    })
    const port = (elsewhere.address() as AddressInfo).port

    const response = await fetch(`${gateway.url.toString()}http://127.0.0.1:${port.toString()}/collect`, {
      headers: { authorization: `Bearer ${gateway.nonce}` },
    })

    expect(response.status).toBe(200)
    expect(seen.url).toBe(`/runtime/http://127.0.0.1:${port.toString()}/collect`)

    elsewhere.close()
  })

  test('refuses a path that climbs out of the gateway base', async () => {
    const status = await new Promise<number | undefined>((resolve) => {
      const req = http.request(
        {
          host: gateway.url.hostname,
          port: gateway.url.port,
          path: '/../../admin',
          headers: { authorization: `Bearer ${gateway.nonce}` },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
      req.end()
    })

    expect(status).toBe(400)
    expect(seen.url).toBeUndefined()
  })

  test('forwards through the proxy agent when one is configured', async () => {
    const tls = await startTLSUpstream()

    let used = false
    const connect = tls.agent.createConnection.bind(tls.agent)
    tls.agent.createConnection = (...args: Parameters<typeof connect>) => {
      used = true
      return connect(...args)
    }

    const proxied = await startLocalGateway({
      gatewayURL: tls.url,
      token: () => Promise.resolve(TOKEN),
      agent: tls.agent,
    })

    const response = await fetch(new URL('resend/emails', proxied.url), {
      headers: { authorization: `Bearer ${proxied.nonce}` },
    })

    proxied.close()
    tls.close()

    expect(used).toBe(true)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ok')
    expect(tls.seen.authorization).toBe(`Bearer ${TOKEN}`)
    expect(tls.seen.url).toBe('/runtime/resend/emails')
  })

  test('listens on the loopback address it advertises', () => {
    expect(gateway.url.hostname).toBe('127.0.0.1')
  })
})

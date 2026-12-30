import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  applyConnectionsEnv,
  localizeContext,
  type ConnectionsContext,
} from '../../../../src/lib/connections/context.js'
import type { EnvironmentVariables } from '../../../../src/utils/types.js'

const GATEWAY = 'https://connections.services.netlify.com/runtime/'
const LOCAL = new URL('http://127.0.0.1:8123/')
const NONCE = 'a-nonce'

const remote = (services: ConnectionsContext['services']): ConnectionsContext => ({
  token: 'gateway-token',
  url: GATEWAY,
  services,
})

describe('localizeContext', () => {
  test('points the context at the local listener and hides the gateway token', () => {
    const { context } = localizeContext(
      remote([{ slug: 'resend', env: { token: ['RESEND_API_KEY'], url: ['RESEND_BASE_URL'] } }]),
      LOCAL,
      NONCE,
    )

    expect(context.token).toBe(NONCE)
    expect(context.url).toBe('http://127.0.0.1:8123/')
    expect(JSON.stringify(context)).not.toContain('gateway-token')
  })

  test('rewrites only the gateway origin of a published value', () => {
    const { context } = localizeContext(
      remote([
        {
          slug: 'dropbox',
          env: { url_vars: [{ name: 'DROPBOX_BASE_URL', value: `${GATEWAY}dropbox/rpc/` }] },
        },
      ]),
      LOCAL,
      NONCE,
    )

    expect(context.services[0].env.url_vars).toEqual([
      { name: 'DROPBOX_BASE_URL', value: 'http://127.0.0.1:8123/dropbox/rpc/' },
    ])
  })

  test('drops a service whose SDK builds its own https URL', () => {
    const { context, unsupported } = localizeContext(
      remote([
        {
          slug: 'dropbox',
          env: {
            token: ['DROPBOX_ACCESS_TOKEN'],
            url_vars: [{ name: 'DROPBOX_API_HOST', value: 'connections.services.netlify.com/runtime/dropbox/rpc' }],
          },
        },
      ]),
      LOCAL,
      NONCE,
    )

    expect(unsupported).toEqual(['dropbox'])
    expect(context.services).toEqual([])
  })
})

describe('applyConnectionsEnv', () => {
  // A developer with one of these exported would otherwise see the service
  // skipped, which is the rule working rather than a failure.
  beforeEach(() => {
    for (const name of ['RESEND_API_KEY', 'RESEND_BASE_URL', 'DROPBOX_BASE_URL']) {
      vi.stubEnv(name, undefined)
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const context = (): ConnectionsContext => ({
    token: NONCE,
    url: 'http://127.0.0.1:8123/',
    services: [{ slug: 'resend', env: { token: ['RESEND_API_KEY'], url: ['RESEND_BASE_URL'] } }],
  })

  test('sets the token and URL aliases a service publishes', () => {
    const env: EnvironmentVariables = {}

    applyConnectionsEnv(env, context())

    expect(env.RESEND_API_KEY).toEqual({ sources: ['internal'], value: NONCE })
    expect(env.RESEND_BASE_URL).toEqual({ sources: ['internal'], value: 'http://127.0.0.1:8123/resend/' })
    expect(env.NETLIFY_CONNECTIONS_TOKEN).toEqual({ sources: ['internal'], value: NONCE })
  })

  test('prefers a published value over the slug-derived one', () => {
    const env: EnvironmentVariables = {}

    applyConnectionsEnv(env, {
      token: NONCE,
      url: 'http://127.0.0.1:8123/',
      services: [
        {
          slug: 'dropbox',
          env: {
            url: ['DROPBOX_BASE_URL'],
            url_vars: [{ name: 'DROPBOX_BASE_URL', value: 'http://127.0.0.1:8123/dropbox/rpc/' }],
          },
        },
      ],
    })

    expect(env.DROPBOX_BASE_URL.value).toBe('http://127.0.0.1:8123/dropbox/rpc/')
  })

  test('leaves a whole service alone when the user set one of its variables', () => {
    const env: EnvironmentVariables = { RESEND_API_KEY: { sources: ['ui'], value: 'sk-mine' } }

    applyConnectionsEnv(env, context())

    expect(env.RESEND_API_KEY.value).toBe('sk-mine')
    expect(env.RESEND_BASE_URL).toBeUndefined()
  })

  test('does not count its own earlier injection as user-set', () => {
    const env: EnvironmentVariables = { RESEND_API_KEY: { sources: ['internal'], value: 'an-older-nonce' } }

    applyConnectionsEnv(env, context())

    expect(env.RESEND_API_KEY.value).toBe(NONCE)
  })
})

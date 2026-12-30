import type { Agent } from 'node:http'

import fetch from 'node-fetch'

import type { NetlifyOptions } from '../../commands/types.js'
import { chalk, log, warn, NETLIFYDEVLOG } from '../../utils/command-helpers.js'
import type { EnvironmentVariables } from '../../utils/types.js'

// https://github.com/netlify/runtime-schemas/blob/main/connections/context.go
export interface ConnectionsEnvVar {
  name: string
  value: string
}

export interface ConnectionsService {
  slug: string
  env: {
    token?: string[]
    url?: string[]
    url_vars?: ConnectionsEnvVar[]
  }
}

export interface ConnectionsContext {
  token: string
  url: string
  services: ConnectionsService[]
}

interface RuntimeContextResponse {
  token?: string
  url?: string
  services?: ConnectionsService[]
  expires_at?: number
}

export interface RemoteConnections {
  context: ConnectionsContext
  expiresAt: number
}

// An optional request on the startup path: a gateway that accepts the
// connection and then stalls must not hold up the dev server.
const REQUEST_TIMEOUT_MS = 10_000

export const fetchConnectionsContext = async ({
  api,
  apiOpts,
  siteID,
}: Pick<NetlifyOptions, 'api' | 'apiOpts'> & { siteID: string }): Promise<RemoteConnections | null> => {
  if (!api.accessToken) {
    return null
  }

  const { agent } = apiOpts as { agent?: Agent }

  try {
    const response = await fetch(`${api.basePath}/sites/${siteID}/connections/runtime-context`, {
      agent,
      headers: { Authorization: `Bearer ${api.accessToken}`, 'User-Agent': apiOpts.userAgent },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!response.ok) {
      // A project the feature is not available to answers 404.
      if (response.status !== 404) {
        warn(`Failed to fetch connections for project ${siteID}: HTTP ${response.status.toString()}`)
      }
      return null
    }

    const body = (await response.json()) as RuntimeContextResponse
    if (!body.token || !body.url || !body.services?.length) {
      return null
    }

    return {
      context: { token: body.token, url: body.url, services: body.services },
      expiresAt: body.expires_at ?? 0,
    }
  } catch (error) {
    warn(`Failed to fetch connections for project ${siteID}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

// Rendering stays the server's: only the gateway origin moves. A value
// rendered as a bare host is one an SDK puts `https://` in front of, which
// cannot reach a listener speaking plain HTTP.
const localize = (value: string, gateway: URL, local: URL): string | null => {
  const base = gateway.toString()
  if (value.startsWith(base)) {
    return local.toString() + value.slice(base.length)
  }

  return value.startsWith(gateway.host + gateway.pathname) ? null : value
}

export const localizeContext = (
  remote: ConnectionsContext,
  local: URL,
  nonce: string,
): { context: ConnectionsContext; unsupported: string[] } => {
  const gateway = new URL(remote.url)
  const unsupported: string[] = []
  const services: ConnectionsService[] = []

  for (const service of remote.services) {
    const urlVars = service.env.url_vars?.map((variable) => ({
      name: variable.name,
      value: localize(variable.value, gateway, local),
    }))

    if (urlVars?.some(({ value }) => value === null)) {
      unsupported.push(service.slug)
      continue
    }

    services.push({
      slug: service.slug,
      env: {
        ...service.env,
        ...(urlVars ? { url_vars: urlVars as ConnectionsEnvVar[] } : {}),
      },
    })
  }

  return { context: { token: nonce, url: local.toString(), services }, unsupported }
}

const namesOf = (service: ConnectionsService): string[] => [
  ...(service.env.token ?? []),
  ...(service.env.url ?? []),
  ...(service.env.url_vars ?? []).map(({ name }) => name),
]

const isUserSet = (name: string, env: EnvironmentVariables): boolean =>
  process.env[name] !== undefined || (name in env && !env[name].sources.includes('internal'))

export const applyConnectionsEnv = (env: EnvironmentVariables, context: ConnectionsContext): void => {
  env.NETLIFY_CONNECTIONS_URL = { sources: ['internal'], value: context.url }
  env.NETLIFY_CONNECTIONS_TOKEN = { sources: ['internal'], value: context.token }

  const applied: string[] = []

  for (const service of context.services) {
    // The rule the function and edge bootstraps apply.
    if (namesOf(service).some((name) => isUserSet(name, env))) {
      continue
    }

    for (const name of service.env.token ?? []) {
      env[name] = { sources: ['internal'], value: context.token }
    }

    const urlVars = service.env.url_vars?.length
      ? service.env.url_vars
      : (service.env.url ?? []).map((name) => ({ name, value: `${context.url}${service.slug}/` }))

    for (const { name, value } of urlVars) {
      env[name] = { sources: ['internal'], value }
    }

    applied.push(service.slug)
  }

  if (applied.length !== 0) {
    log(`${NETLIFYDEVLOG} Injected connections env vars for: ${applied.map((slug) => chalk.yellow(slug)).join(', ')}`)
  }
}

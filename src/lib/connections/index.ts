import type https from 'node:https'

import type { NetlifyOptions } from '../../commands/types.js'
import { NETLIFYDEVWARN, chalk, log } from '../../utils/command-helpers.js'
import type { EnvironmentVariables } from '../../utils/types.js'

import {
  applyConnectionsEnv,
  fetchConnectionsContext,
  localizeContext,
  type ConnectionsContext,
  type RemoteConnections,
} from './context.js'
import { startLocalGateway } from './local-gateway.js'

export type { ConnectionsContext } from './context.js'

// Re-minted this long before expiry, so no call carries a token that dies in
// flight.
const REFRESH_MARGIN_MS = 60_000

// What an answer without expires_at is assumed to be good for, rather than
// treating it as already expired and re-fetching on every call.
const ASSUMED_TTL_MS = 5 * 60_000

// How long a failed refresh waits, so a gateway that is down is not asked
// again by every call.
const RETRY_BACKOFF_MS = 30_000

const expiryOf = ({ expiresAt }: RemoteConnections): number =>
  expiresAt === 0 ? Date.now() + ASSUMED_TTL_MS : expiresAt * 1000

export interface Connections {
  context: ConnectionsContext
  close: () => void
}

// Setting nothing is the same answer a deployed invocation without grants gets.
export const setupConnections = async ({
  api,
  apiOpts,
  env,
  siteID,
}: Pick<NetlifyOptions, 'api' | 'apiOpts'> & {
  env: EnvironmentVariables
  siteID: string | undefined
}): Promise<Connections | null> => {
  if (!siteID) {
    return null
  }

  const fetched = await fetchConnectionsContext({ api, apiOpts, siteID })
  if (!fetched) {
    return null
  }

  let remote: RemoteConnections = fetched
  let goodUntil = expiryOf(fetched)
  let retryAfter = 0
  let refreshing: Promise<void> | undefined

  const current = async (): Promise<string> => {
    if (goodUntil - Date.now() > REFRESH_MARGIN_MS || Date.now() < retryAfter) {
      return remote.context.token
    }

    // One refresh at a time: a burst of calls inside the margin would
    // otherwise each mint, and each warn when minting fails.
    refreshing ??= fetchConnectionsContext({ api, apiOpts, siteID })
      .then((refreshed) => {
        if (refreshed) {
          remote = refreshed
          goodUntil = expiryOf(refreshed)
          return
        }

        // Held apart from the token's own expiry, which has not moved.
        retryAfter = Date.now() + RETRY_BACKOFF_MS
      })
      .finally(() => {
        refreshing = undefined
      })

    await refreshing

    return remote.context.token
  }

  const { agent } = apiOpts as { agent?: https.Agent }
  const gateway = await startLocalGateway({ gatewayURL: remote.context.url, token: current, agent })

  const { context, unsupported } = localizeContext(remote.context, gateway.url, gateway.nonce)

  if (unsupported.length !== 0) {
    log(
      `${NETLIFYDEVWARN} These connectors need a host name their SDK can reach over HTTPS, so they are not available locally: ${unsupported
        .map((slug) => chalk.yellow(slug))
        .join(', ')}`,
    )
  }

  if (context.services.length === 0) {
    gateway.close()
    return null
  }

  applyConnectionsEnv(env, context)

  return { context, close: gateway.close }
}

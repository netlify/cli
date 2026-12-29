import type { AIGatewayContext } from '@netlify/ai/bootstrap'

import type { ConnectionsContext } from '../lib/connections/index.js'

import type BaseCommand from '../commands/base-command.js'
import type { NetlifyOptions, NetlifySite } from '../commands/types.js'
import type { BlobsContextWithEdgeAccess } from '../lib/blobs/blobs.js'
import type { FunctionsRegistry } from '../lib/functions/registry.js'
import type { GeolocationMode } from '../lib/geo-location.js'

import { exit, log, NETLIFYDEVERR, type NormalizedCachedConfigConfig } from './command-helpers.js'
import { startProxy } from './proxy.js'
import type { LocalState, SiteInfo } from './types.js'
import type { ServerSettings } from './types.js'

interface InspectSettings {
  // Inspect enabled
  enabled: boolean
  // Pause on breakpoints
  pause: boolean
  // Host/port override (optional)
  address?: string
}

export const generateInspectSettings = (
  edgeInspect: boolean | string | undefined,
  edgeInspectBrk: boolean | string | undefined,
): InspectSettings => {
  const enabled = Boolean(edgeInspect) || Boolean(edgeInspectBrk)
  const pause = Boolean(edgeInspectBrk)
  const getAddress = () => {
    if (edgeInspect) {
      return typeof edgeInspect === 'string' ? edgeInspect : undefined
    }
    if (edgeInspectBrk) {
      return typeof edgeInspectBrk === 'string' ? edgeInspectBrk : undefined
    }
    return undefined
  }

  return {
    enabled,
    pause,
    address: getAddress(),
  }
}

export const startProxyServer = async ({
  accountId,
  aiGatewayContext,
  connectionsContext,
  api,
  blobsContext,
  command,
  config,
  configPath,
  debug,
  disableEdgeFunctions,
  env,
  functionsRegistry,
  geoCountry,
  geolocationMode,
  getUpdatedConfig,
  inspectSettings,
  offline,
  projectDir,
  repositoryRoot,
  settings,
  site,
  siteInfo,
  state,
  watchIgnore,
  deployEnvironment,
}: {
  accountId: string | undefined
  aiGatewayContext?: AIGatewayContext | null
  connectionsContext?: ConnectionsContext | null
  api?: NetlifyOptions['api']
  blobsContext?: BlobsContextWithEdgeAccess
  command: BaseCommand
  config: NormalizedCachedConfigConfig
  // An override for the Netlify config path
  configPath?: string
  debug: boolean | undefined
  disableEdgeFunctions: boolean | undefined
  env: NetlifyOptions['cachedConfig']['env']
  inspectSettings: InspectSettings
  getUpdatedConfig: () => Promise<NormalizedCachedConfigConfig>
  geolocationMode: GeolocationMode
  geoCountry: string | undefined
  settings: ServerSettings
  offline: boolean | undefined
  site: NetlifySite
  siteInfo: SiteInfo
  projectDir: string
  repositoryRoot?: string
  state: LocalState
  watchIgnore: string[]
  functionsRegistry?: FunctionsRegistry
  deployEnvironment: { key: string; value: string; isSecret: boolean; scopes: string[] }[]
}) => {
  const url = await startProxy({
    aiGatewayContext,
    connectionsContext,
    blobsContext,
    command,
    config,
    configPath: configPath || site.configPath,
    debug,
    disableEdgeFunctions,
    env,
    functionsRegistry,
    geolocationMode,
    geoCountry,
    getUpdatedConfig,
    inspectSettings,
    offline,
    projectDir,
    settings,
    state,
    siteInfo,
    accountId,
    repositoryRoot,
    api,
    watchIgnore,
    deployEnvironment,
  })
  if (!url) {
    log(NETLIFYDEVERR, `Unable to start proxy server on port '${settings.port}'`)
    exit(1)
  }

  return url
}

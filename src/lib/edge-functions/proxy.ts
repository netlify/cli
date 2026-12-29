import { Buffer } from 'buffer'
import { rm } from 'fs/promises'
import type { IncomingMessage, ClientRequest } from 'http'
import { join, resolve } from 'path'

import * as bundler from '@netlify/edge-bundler'
import type { AIGatewayContext } from '@netlify/ai/bootstrap'

import type { ConnectionsContext } from '../connections/index.js'
import getAvailablePort from 'get-port'

import type BaseCommand from '../../commands/base-command.js'
import {
  NETLIFYDEVERR,
  type NormalizedCachedConfigConfig,
  chalk,
  logAndThrowError,
} from '../../utils/command-helpers.js'
import { type FeatureFlags, getFeatureFlagsFromSiteInfo } from '../../utils/feature-flags.js'
import type { BlobsContextWithEdgeAccess } from '../blobs/blobs.js'
import { type GeolocationMode, getGeoLocation } from '../geo-location.js'
import { getPathInProject } from '../settings.js'
import { type Spinner, startSpinner, stopSpinner } from '../spinner.js'
import type { EnvironmentVariables, LocalState, ServerSettings, SiteInfo } from '../../utils/types.js'

import { getBootstrapURL } from './bootstrap.js'
import { DIST_IMPORT_MAP_PATH, EDGE_FUNCTIONS_SERVE_FOLDER } from './consts.js'
import { getFeatureFlagsHeader, getInvocationMetadataHeader, headers } from './headers.js'
import { EdgeFunctionsRegistryImpl } from './registry.js'

export type EdgeFunctionDeclaration = bundler.Declaration

const headersSymbol = Symbol('Edge Functions Headers')

const LOCAL_HOST = '127.0.0.1'

type ExtendedIncomingMessage = IncomingMessage & { [headersSymbol]: Record<string, string> }
type EdgeFunctionsCandidateRequest = IncomingMessage & { [headersSymbol]?: Record<string, string> }

type InspectSettings = Parameters<typeof bundler.serve>[0]['inspectSettings']

const getDownloadUpdateFunctions = () => {
  let spinner: Spinner

  const onAfterDownload = (error_: unknown) => {
    stopSpinner({ error: Boolean(error_), spinner })
  }

  const onBeforeDownload = () => {
    spinner = startSpinner({ text: 'Setting up the Edge Functions environment. This may take a couple of minutes.' })
  }

  return {
    onAfterDownload,
    onBeforeDownload,
  }
}

export const handleProxyRequest = (req: ExtendedIncomingMessage, proxyReq: ClientRequest): void => {
  Object.entries(req[headersSymbol]).forEach(([header, value]) => {
    proxyReq.setHeader(header, value)
  })
}

export const createSiteInfoHeader = (
  siteInfo: { id?: string | undefined; name?: string | undefined; url?: string | undefined },
  localURL?: string,
): string => {
  const { id, name, url } = siteInfo
  const site = { id, name, url: localURL ?? url }
  const siteString = JSON.stringify(site)
  return Buffer.from(siteString).toString('base64')
}

const createAccountInfoHeader = ({ id }: { id: string | undefined }) => {
  const account = { id }
  const accountString = JSON.stringify(account)
  return Buffer.from(accountString).toString('base64')
}

export const initializeProxy = async ({
  accountId,
  aiGatewayContext,
  connectionsContext,
  blobsContext,
  command,
  config,
  configPath,
  debug,
  env: configEnv,
  geoCountry,
  geolocationMode,
  getUpdatedConfig,
  inspectSettings,
  mainPort,
  offline,
  passthroughPort,
  projectDir,
  repositoryRoot,
  settings,
  siteInfo,
  state,
  watchIgnore,
  deployEnvironment,
}: {
  accountId: string | undefined
  aiGatewayContext?: AIGatewayContext | null
  connectionsContext?: ConnectionsContext | null
  blobsContext?: BlobsContextWithEdgeAccess | undefined
  command: BaseCommand
  config: NormalizedCachedConfigConfig
  configPath?: string | undefined
  debug: boolean | undefined
  env: EnvironmentVariables
  offline: boolean | undefined
  geoCountry?: string | undefined
  geolocationMode: GeolocationMode
  getUpdatedConfig: () => Promise<NormalizedCachedConfigConfig>
  inspectSettings: InspectSettings
  mainPort: number
  passthroughPort: number
  projectDir: string
  repositoryRoot?: string
  settings: ServerSettings
  siteInfo: SiteInfo
  state: LocalState
  watchIgnore: string[]
  deployEnvironment: { key: string; value: string; isSecret: boolean; scopes: string[] }[]
}) => {
  const isolatePort = await getAvailablePort()
  const runtimeFeatureFlags = ['edge_functions_bootstrap_failure_mode', 'edge_functions_bootstrap_populate_environment']
  const protocol = settings.https ? 'https' : 'http'
  const buildFeatureFlags = { ...getFeatureFlagsFromSiteInfo(siteInfo), edge_functions_npm_modules: true }

  // Initializes the server, bootstrapping the Deno CLI and downloading it from
  // the network if needed. We don't want to wait for that to be completed, or
  // the command will be left hanging.
  const server = prepareServer({
    aiGatewayContext,
    command,
    config,
    configPath,
    debug,
    env: configEnv,
    featureFlags: buildFeatureFlags,
    getUpdatedConfig,
    inspectSettings,
    port: isolatePort,
    projectDir,
    publishDir: settings.dist,
    repositoryRoot,
    watchIgnore,
    deployEnvironment,
  })
  return async (req: EdgeFunctionsCandidateRequest) => {
    if (req.headers[headers.Passthrough] !== undefined) {
      return
    }

    const [geoLocation, registry] = await Promise.all([
      getGeoLocation({ mode: geolocationMode, geoCountry, offline, state }),
      server,
    ])

    if (!registry) return

    // Setting header with geolocation and site info.
    req.headers[headers.Geo] = Buffer.from(JSON.stringify(geoLocation)).toString('base64')
    req.headers[headers.DeployID] = '0'
    req.headers[headers.DeployContext] = 'dev'
    req.headers[headers.Site] = createSiteInfoHeader(siteInfo, `${protocol}://localhost:${mainPort}`)
    req.headers[headers.Account] = createAccountInfoHeader({ id: accountId })

    if (blobsContext?.edgeURL && blobsContext?.token) {
      req.headers[headers.BlobsInfo] = Buffer.from(
        JSON.stringify({ url: blobsContext.edgeURL, url_uncached: blobsContext.edgeURL, token: blobsContext.token }),
      ).toString('base64')
    }

    if (aiGatewayContext) {
      req.headers[headers.AIGateway] = Buffer.from(JSON.stringify(aiGatewayContext)).toString('base64')
    }

    await registry.initialize()

    const url = new URL(req.url!, `http://${LOCAL_HOST}:${mainPort}`)
    const { functionNames, invocationMetadata } = registry.matchURLPath(url.pathname, req.method!, req.headers)

    if (functionNames.length === 0) {
      return
    }

    req[headersSymbol] = {
      // Set here rather than on req.headers: an unmatched request carries
      // those on to the framework server or an external proxy rule.
      ...(connectionsContext
        ? { [headers.Connections]: Buffer.from(JSON.stringify(connectionsContext)).toString('base64') }
        : {}),
      [headers.FeatureFlags]: getFeatureFlagsHeader(runtimeFeatureFlags),
      [headers.ForwardedProtocol]: `${protocol}:`,
      [headers.Functions]: functionNames.join(','),
      [headers.InvocationMetadata]: getInvocationMetadataHeader(invocationMetadata),
      [headers.IP]: LOCAL_HOST,
      [headers.Passthrough]: 'passthrough',
      [headers.PassthroughHost]: `localhost:${passthroughPort}`,
      [headers.PassthroughProtocol]: 'http:',
    }

    if (debug) {
      req[headersSymbol][headers.DebugLogging] = '1'
    }

    return `http://${LOCAL_HOST}:${isolatePort}`
  }
}

export const isEdgeFunctionsRequest = (req: IncomingMessage): req is ExtendedIncomingMessage =>
  Object.hasOwn(req, headersSymbol)

const prepareServer = async ({
  aiGatewayContext,
  command,
  config,
  configPath,
  debug,
  env: configEnv,
  featureFlags,
  getUpdatedConfig,
  inspectSettings,
  port,
  projectDir,
  publishDir,
  repositoryRoot,
  watchIgnore,
  deployEnvironment,
}: {
  aiGatewayContext?: AIGatewayContext | null
  command: BaseCommand
  config: NormalizedCachedConfigConfig
  configPath?: string | undefined
  debug: boolean | undefined
  env: Record<string, { sources: string[]; value: string }>
  featureFlags: FeatureFlags
  getUpdatedConfig: () => Promise<NormalizedCachedConfigConfig>
  inspectSettings: InspectSettings
  port: number
  projectDir: string
  publishDir: string
  repositoryRoot?: string
  watchIgnore: string[]
  deployEnvironment: { key: string; value: string; isSecret: boolean; scopes: string[] }[]
}) => {
  try {
    const distImportMapPath = getPathInProject([DIST_IMPORT_MAP_PATH])
    const servePath = resolve(projectDir, command.getPathInProject(EDGE_FUNCTIONS_SERVE_FOLDER))

    await rm(servePath, { force: true, recursive: true })

    const runIsolate = await bundler.serve({
      ...getDownloadUpdateFunctions(),
      basePath: projectDir,
      bootstrapURL: await getBootstrapURL(),
      debug,
      distImportMapPath: join(projectDir, distImportMapPath),
      featureFlags,
      formatExportTypeError: (name) =>
        `${NETLIFYDEVERR} ${chalk.red('Failed')} to load Edge Function ${chalk.yellow(
          name,
        )}. The file does not seem to have a function, or an object with a \`fetch\` method, as the default export.`,
      formatImportError: (name) =>
        `${NETLIFYDEVERR} ${chalk.red('Failed')} to run Edge Function ${chalk.yellow(name)}:`,
      inspectSettings,
      port,
      rootPath: repositoryRoot,
      servePath,
    })
    const registry = new EdgeFunctionsRegistryImpl({
      aiGatewayContext,
      bundler,
      command,
      config,
      configPath,
      debug,
      env: configEnv,
      featureFlags,
      getUpdatedConfig,
      importMapFromTOML: config.functions?.['*'].deno_import_map,
      projectDir,
      publishDir,
      runIsolate,
      servePath,
      watchIgnore,
      deployEnvironment: deployEnvironment
        .filter(({ scopes }) => scopes.includes('functions'))
        // Scopes should be opaque to the functions registry: We just filtered down to only variables
        // should be applied to functions.
        .map(({ scopes, ...rest }) => rest),
    })

    return registry
  } catch (error) {
    return logAndThrowError(error instanceof Error ? error.message : error?.toString())
  }
}

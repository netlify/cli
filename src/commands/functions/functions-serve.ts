import { join } from 'path'

import { parseAIGatewayContext, setupAIGateway } from '@netlify/ai/bootstrap'

import { getBlobsContextWithEdgeAccess } from '../../lib/blobs/blobs.js'
import { setupConnections } from '../../lib/connections/index.js'
import { startFunctionsServer } from '../../lib/functions/server.js'
import { NETLIFYDEVLOG, log } from '../../utils/command-helpers.js'
import { printBanner } from '../../utils/dev-server-banner.js'
import {
  UNLINKED_SITE_MOCK_ID,
  acquirePort,
  getDotEnvVariables,
  getSiteInformation,
  injectEnvVariables,
} from '../../utils/dev.js'
import { getFunctionsDir } from '../../utils/functions/index.js'
import { getProxyUrl } from '../../utils/proxy.js'
import type BaseCommand from '../base-command.js'
import type { FunctionsServeOptionValues } from './option_values.js'

const DEFAULT_PORT = 9999

export const functionsServe = async (options: FunctionsServeOptionValues, command: BaseCommand) => {
  const { api, config, site, siteInfo, state } = command.netlify

  const functionsDir = getFunctionsDir({ options, config }, join('netlify', 'functions'))
  let { env } = command.netlify.cachedConfig

  env.NETLIFY_DEV = { sources: ['internal'], value: 'true' }

  env = await getDotEnvVariables({ devConfig: { ...config.dev }, env, site })

  const { accountId, capabilities, siteUrl, timeouts } = await getSiteInformation({
    offline: options.offline,
    api,
    site,
    siteInfo,
  })

  if (!options.offline && !capabilities.aiGatewayDisabled) {
    const resolvedAccountId = accountId ?? command.netlify.accounts[0]?.id
    await setupAIGateway({
      api,
      env,
      siteID: site.id,
      siteURL: siteUrl,
      accountID: resolvedAccountId,
      siteHasDeploy: !!siteInfo.published_deploy,
    })
  } else if (!options.offline && capabilities.aiGatewayDisabled) {
    log(`${NETLIFYDEVLOG} AI Gateway is disabled for this account`)
  }

  const connections = options.offline
    ? null
    : await setupConnections({ api, apiOpts: command.netlify.apiOpts, env, siteID: site.id })

  injectEnvVariables(env)

  const functionsPort = await acquirePort({
    configuredPort: options.port || config.dev?.functionsPort,
    defaultPort: DEFAULT_PORT,
    errorMessage: 'Could not acquire configured functions port',
  })

  const blobsContext = await getBlobsContextWithEdgeAccess({
    debug: options.debug,
    projectRoot: command.workingDir,
    siteID: site.id ?? UNLINKED_SITE_MOCK_ID,
  })

  const aiGatewayContext = parseAIGatewayContext(env.AI_GATEWAY?.value)

  await startFunctionsServer({
    loadDistFunctions: process.env.NETLIFY_FUNCTIONS_SERVE_LOAD_DIST_FUNCTIONS === 'true',
    aiGatewayContext,
    connectionsContext: connections?.context ?? null,
    blobsContext,
    config,
    debug: options.debug,
    command,
    settings: { functions: functionsDir, functionsPort },
    site,
    siteInfo,
    siteUrl,
    capabilities,
    timeouts,
    generatedFunctions: [],
    // @ts-expect-error FIXME: `functions:serve` has no `--geo` option, so this is always `undefined`
    geolocationMode: options.geo,
    // @ts-expect-error FIXME: `functions:serve` has no `--country` option
    geoCountry: options.country,
    offline: options.offline,
    state,
    accountId,
    deployEnvironment: [],
  })

  const url = getProxyUrl({ port: functionsPort })
  printBanner({ url })
}

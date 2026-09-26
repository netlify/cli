import type { NetlifyAPI } from '@netlify/api'

import { chalk, log, logAndThrowError, logError, netlifyCommand, warn } from '../../utils/command-helpers.js'
import type { SiteInfo } from '../../utils/types.js'
import type BaseCommand from '../base-command.js'

import {
  createColorAssigner,
  DEPLOY_ID_RE,
  formatJsonLine,
  formatLogLine,
  parseTimeValue,
  resolveDeployFromUrl,
  SOURCE_INDICATORS,
  SOURCE_LABELS,
} from './log-api.js'
import type { LogEntry } from './log-api.js'
import { LOG_LEVELS_LIST, CLI_LOG_LEVEL_CHOICES_STRING } from './log-levels.js'
import type { LogsOptionValues } from './option_values.js'
import {
  fetchDeployHistoricalLogs,
  findCurrentBuildingDeploy,
  findLatestFinishedDeploy,
  findLatestReadyDeploy,
  isDeployFinished,
  streamDeploy,
} from './sources/deploy.js'
import { fetchEdgeFunctionHistoricalLogs, streamEdgeFunctions } from './sources/edge-functions.js'
import {
  fetchFunctionHistoricalLogs,
  listFunctions,
  selectFunctions,
  streamFunctions,
  validateFunctionCount,
} from './sources/functions.js'
import { fetchServerHistoricalLogs, streamServer } from './sources/server.js'
import { getErrorMessage } from '../../utils/errors.js'

type Source = 'functions' | 'edge-functions' | 'deploy' | 'server'
const VALID_SOURCES: Source[] = ['functions', 'edge-functions', 'deploy', 'server']
const DEFAULT_SINCE = '10m'
const DEPLOY_STREAM_IDLE_CLOSE_MS = 3_000

// Server logs from a deploy without a branch are recorded under this branch.
const NO_BRANCH_PRODUCTION = '__nf-no-branch-production-traffic'

// getProductionBranches returns the branches that make up production, the same
// ones the Netlify UI shows as a server's production logs.
const getProductionBranches = (siteInfo: SiteInfo): string[] => {
  const publishedBranch = siteInfo.published_deploy?.branch
  const branches = siteInfo.build_settings?.provider
    ? [siteInfo.build_settings.repo_branch, publishedBranch]
    : // CLI deploys can have an empty branch.
      [publishedBranch?.length ? publishedBranch : 'main']

  return [...new Set([...branches.filter((branch): branch is string => Boolean(branch)), NO_BRANCH_PRODUCTION])]
}

const parseSources = (rawSources: string[]): Source[] => {
  const sources: Source[] = []
  for (const rawSource of rawSources) {
    const source = VALID_SOURCES.find((validSource) => validSource === rawSource)
    if (!source) {
      throw new Error(`Invalid --source value "${rawSource}". Valid values are: ${VALID_SOURCES.join(', ')}`)
    }
    if (!sources.includes(source)) {
      sources.push(source)
    }
  }
  return sources
}

const SOURCE_TO_ENTRY_SOURCE: Record<Source, LogEntry['source']> = {
  functions: 'function',
  'edge-functions': 'edge-function',
  deploy: 'deploy',
  server: 'server',
}

const humanizeTimeRange = (sinceValue: string | undefined, untilValue: string | undefined): string => {
  if (!sinceValue && !untilValue) {
    return 'for the last 10 minutes'
  }
  if (sinceValue && !untilValue) {
    return `for the last ${sinceValue}`
  }
  if (sinceValue && untilValue) {
    return `from ${sinceValue} to ${untilValue}`
  }
  return ''
}

const printHeader = (sources: Source[], timeDescription: string, isFollow: boolean) => {
  const sourceNames = sources.map((s) => {
    switch (s) {
      case 'functions':
        return 'functions'
      case 'edge-functions':
        return 'edge functions'
      case 'deploy':
        return 'deploy'
      case 'server':
        return 'server'
    }
  })

  const sourceList =
    sourceNames.length <= 2
      ? sourceNames.join(' and ')
      : `${sourceNames.slice(0, -1).join(', ')}, and ${String(sourceNames.at(-1))}`

  if (isFollow) {
    log(`Streaming logs from ${sourceList}:`)
  } else {
    log(`Showing logs from ${sourceList} ${timeDescription}:`)
  }
  log('')

  // Emoji are typically 2 columns wide; 𝒇 (U+1D487) is 1 column.
  // Pad single-width indicators so labels align.
  const INDICATOR_PAD: Record<string, string> = {
    function: ' ',
  }

  const activeSources = sources.map((s) => SOURCE_TO_ENTRY_SOURCE[s])
  for (const source of activeSources) {
    const pad = INDICATOR_PAD[source] ?? ''
    log(`  ${SOURCE_INDICATORS[source]}${pad}  ${chalk.dim(SOURCE_LABELS[source])}`)
  }
  log('')
}

const printEntry = (
  entry: LogEntry,
  levelsToPrint: string[],
  json: boolean,
  colorFn?: (text: string) => string,
): void => {
  const level = entry.level || 'INFO'
  if (!levelsToPrint.includes(level.toLowerCase())) {
    return
  }
  if (json) {
    process.stdout.write(`${formatJsonLine(entry)}\n`)
  } else {
    log(formatLogLine(entry, colorFn))
  }
}

export const logsCommand = async (options: LogsOptionValues, command: BaseCommand) => {
  const client = command.netlify.api
  const { site, siteInfo } = command.netlify
  const siteId = site.id

  if (!siteId) {
    return logAndThrowError('You must link a project before viewing logs.')
  }

  const levelFlags = options.level
  if (levelFlags && !levelFlags.every((level) => LOG_LEVELS_LIST.includes(level))) {
    return logAndThrowError(`Invalid log level. Choices are: ${CLI_LOG_LEVEL_CHOICES_STRING.toString()}`)
  }
  const levelsToPrint: string[] = levelFlags ?? LOG_LEVELS_LIST
  const json = Boolean(options.json)
  const follow = Boolean(options.follow)

  if (follow && (options.since || options.until)) {
    return logAndThrowError('--follow cannot be used together with --since/--until.')
  }

  let sources: Source[]
  const rawSources = options.source
  const functionNames = options.function ?? []
  const edgeFunctionNames = options.edgeFunction ?? []

  if (rawSources) {
    try {
      sources = parseSources(rawSources)
    } catch (error) {
      return logAndThrowError(getErrorMessage(error))
    }
  } else {
    sources = []
    if (functionNames.length > 0) {
      sources.push('functions')
    }
    if (edgeFunctionNames.length > 0) {
      sources.push('edge-functions')
    }
    if (sources.length === 0) {
      sources = ['functions', 'edge-functions']
      if (siteInfo.published_deploy?.server) {
        sources.push('server')
      }
    }
  }
  let deployId: string | undefined
  let deployTargeted = false
  let urlBranch: string | undefined
  if (options.deployId) {
    const explicitDeployId = options.deployId.trim()
    if (!DEPLOY_ID_RE.test(explicitDeployId)) {
      return logAndThrowError(`Invalid --deploy-id value: ${explicitDeployId}. Expected a deploy ID.`)
    }
    if (options.url) {
      return logAndThrowError('--deploy-id cannot be used together with --url.')
    }
    deployId = explicitDeployId
    deployTargeted = true
  } else if (options.url) {
    try {
      const resolved = await resolveDeployFromUrl(options.url, client, siteId, siteInfo)
      deployId = resolved.deployId
      urlBranch = resolved.branch
      deployTargeted = deployId !== undefined
    } catch (error) {
      const message = getErrorMessage(error)
      if (message.includes("doesn't seem to match") && siteInfo.name) {
        const parts = [
          netlifyCommand(),
          'logs',
          ...(options.since ? [`--since ${options.since}`] : []),
          `--url https://${siteInfo.name}.netlify.app`,
        ].join(' ')
        return logAndThrowError(`${message}\nTry running ${chalk.cyan(parts)}`)
      }
      return logAndThrowError(message)
    }
  }

  // A branch URL shows the branch's server logs. A deploy ID or permalink shows
  // that deploy's, whichever branch it's on.
  const serverDeployId = deployTargeted && !urlBranch ? deployId : undefined
  let serverBranches: string[] = []
  if (urlBranch) {
    serverBranches = [urlBranch]
  } else if (!serverDeployId) {
    serverBranches = getProductionBranches(siteInfo)
  }

  const now = Date.now()
  let historicalRange: { from: number; to: number } | undefined
  if (!follow) {
    if (options.until && !options.since) {
      return logAndThrowError('--until requires --since to also be set.')
    }
    try {
      const fromValue = options.since ?? DEFAULT_SINCE
      const from = parseTimeValue(fromValue, now)
      const to = options.until ? parseTimeValue(options.until, now) : now
      if (from >= to) {
        return logAndThrowError('--since must be earlier than --until.')
      }
      historicalRange = { from, to }
    } catch (error) {
      return logAndThrowError(getErrorMessage(error))
    }
  }

  if (!deployId && (sources.includes('edge-functions') || sources.includes('deploy'))) {
    if (follow && sources.includes('deploy')) {
      const buildingDeployId = await findCurrentBuildingDeploy(client, siteId)
      if (!buildingDeployId && sources.length === 1) {
        return logAndThrowError(
          'No active builds. Remove --source deploy or omit --follow to view historical deploy logs.',
        )
      }
      if (buildingDeployId) {
        deployId = buildingDeployId
      }
    }

    if (!deployId) {
      const latestId = sources.includes('deploy')
        ? await findLatestFinishedDeploy(client, siteId)
        : await findLatestReadyDeploy(client, siteId)
      if (latestId) {
        deployId = latestId
      }
    }
  }

  const sinceValue = options.since ?? DEFAULT_SINCE
  const untilValue = options.until

  if (historicalRange) {
    await runHistoricalMode({
      sources,
      client,
      siteId,
      accessToken: client.accessToken,
      deployId,
      functionNames,
      edgeFunctionNames,
      from: historicalRange.from,
      to: historicalRange.to,
      levelsToPrint,
      serverBranches,
      serverDeployId,
      json,
      timeDescription: humanizeTimeRange(sinceValue, untilValue),
    })
    return
  }

  if (!json) {
    printHeader(sources, '', true)
  }

  await runFollowMode({
    sources,
    client,
    siteId,
    accessToken: client.accessToken,
    deployId,
    deployTargeted,
    functionNames,
    edgeFunctionNames,
    levelsToPrint,
    serverBranches,
    serverDeployId,
    json,
  })
}

const runHistoricalMode = async ({
  sources,
  client,
  siteId,
  accessToken,
  deployId,
  functionNames,
  edgeFunctionNames,
  from,
  to,
  levelsToPrint,
  serverBranches,
  serverDeployId,
  json,
  timeDescription,
}: {
  sources: Source[]
  client: NetlifyAPI
  siteId: string
  accessToken: string | null | undefined
  deployId?: string
  functionNames: string[]
  edgeFunctionNames: string[]
  from: number
  to: number
  levelsToPrint: string[]
  serverBranches: string[]
  serverDeployId?: string
  json: boolean
  timeDescription: string
}) => {
  const allEntries: LogEntry[] = []

  if (sources.includes('deploy') && deployId) {
    const deployEntries = await fetchDeployHistoricalLogs({
      siteId,
      accessToken,
      deployId,
      from,
      to,
    })
    allEntries.push(...deployEntries)
  }

  if (sources.includes('functions')) {
    const allFunctions = await listFunctions(client, siteId, deployId)
    if (allFunctions.length > 0) {
      const selected = selectFunctions(allFunctions, functionNames)
      const entries = await fetchFunctionHistoricalLogs({
        functions: selected,
        siteId,
        accessToken,
        from,
        to,
        deployId,
      })
      for (const entry of entries) {
        allEntries.push(entry)
      }
    }
  }

  if (sources.includes('edge-functions')) {
    const entries = await fetchEdgeFunctionHistoricalLogs({
      siteId,
      accessToken,
      from,
      to,
      deployId,
      filterNames: edgeFunctionNames,
    })
    for (const entry of entries) {
      allEntries.push(entry)
    }
  }

  let serverLogsTruncated = false
  if (sources.includes('server')) {
    const { entries, truncated } = await fetchServerHistoricalLogs({
      apiBase: client.basePath,
      siteId,
      accessToken,
      from,
      to,
      levels: levelsToPrint,
      branches: serverBranches,
      deployId: serverDeployId,
    })
    allEntries.push(...entries)
    serverLogsTruncated = truncated
  }

  allEntries.sort((a, b) => a.ts - b.ts)

  if (allEntries.length === 0) {
    log('No logs found for the given time range.')
    return
  }

  if (!json) {
    printHeader(sources, timeDescription, false)
  }

  const assignColor = createColorAssigner()
  for (const entry of allEntries) {
    const key = `${entry.source}:${entry.name}`
    printEntry(entry, levelsToPrint, json, assignColor(key))
  }

  if (serverLogsTruncated) {
    const message = 'Only the most recent server logs are shown. Narrow --since/--until to see older ones.'
    if (json) {
      process.stderr.write(`Warning: ${message}\n`)
    } else {
      warn(message)
    }
  }
}

export const runFollowMode = async ({
  sources,
  client,
  siteId,
  accessToken,
  deployId,
  deployTargeted,
  functionNames,
  edgeFunctionNames,
  levelsToPrint,
  serverBranches,
  serverDeployId,
  json,
}: {
  sources: Source[]
  client: NetlifyAPI
  siteId: string
  accessToken: string | null | undefined
  deployId?: string
  deployTargeted: boolean
  functionNames: string[]
  edgeFunctionNames: string[]
  levelsToPrint: string[]
  serverBranches: string[]
  serverDeployId?: string
  json: boolean
}) => {
  const assignColor = createColorAssigner()

  const onEntry = (entry: LogEntry) => {
    const key = `${entry.source}:${entry.name}`
    printEntry(entry, levelsToPrint, json, assignColor(key))
  }

  const onStreamError = (error: Error) => {
    logError(error)
    process.exitCode = 1
  }

  if (sources.includes('deploy')) {
    const deployStreamId = deployTargeted ? deployId : await findCurrentBuildingDeploy(client, siteId)
    if (deployStreamId) {
      const finished = deployTargeted
        ? await isDeployFinished(client, siteId, deployStreamId).catch(() => false)
        : false
      streamDeploy(
        siteId,
        deployStreamId,
        accessToken,
        onEntry,
        () => {
          if (!json) {
            log(chalk.dim('Deploy stream closed.'))
          }
        },
        { closeWhenIdleMs: finished ? DEPLOY_STREAM_IDLE_CLOSE_MS : undefined },
      )
    }
  }

  if (sources.includes('functions')) {
    const allFunctions = await listFunctions(client, siteId, deployId)
    if (allFunctions.length > 0) {
      try {
        const selected = selectFunctions(allFunctions, functionNames)
        if (functionNames.length === 0) {
          validateFunctionCount(selected.length)
        }
        streamFunctions(selected, siteId, accessToken, onEntry, deployId, onStreamError)
      } catch (error) {
        return logAndThrowError(getErrorMessage(error))
      }
    }
  }

  if (sources.includes('edge-functions') && deployId) {
    streamEdgeFunctions(siteId, deployId, accessToken, edgeFunctionNames, onEntry, onStreamError)
  }

  if (sources.includes('server')) {
    streamServer({
      apiBase: client.basePath,
      siteId,
      accessToken,
      levels: levelsToPrint,
      branches: serverBranches,
      deployId: serverDeployId,
      onEntry,
      onError: logError,
    })
  }
}

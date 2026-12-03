import { readFile } from 'fs/promises'
import path, { join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'

import { getServerEntry } from '@netlify/build'
import {
  zipFunctions,
  zipServer,
  type Config as FunctionsConfig,
  type FunctionResult,
  type NetlifyServerConfig,
  type ServerResult,
  type TrafficRules,
} from '@netlify/zip-it-and-ship-it'

import type BaseCommand from '../../commands/base-command.js'
import type { FeatureFlags } from '../feature-flags.js'
import { INTERNAL_FUNCTIONS_FOLDER } from '../functions/functions.js'

import { hasherCtor, manifestCollectorCtor } from './hasher-segments.js'
import type { StatusCallback } from './status-cb.js'
import type { FunctionUploadFile, ServerUploadFile } from './upload-files.js'

// Maximum age of functions manifest (2 minutes).
const MANIFEST_FILE_TTL = 12e4

// The deploy API's `server` object.
interface ServerPayload {
  sha: string
  generator?: ServerResult['generator']
  region?: string
  instance_size?: ServerResult['instanceSize']
  routes?: ServerResult['routes']
  excluded_routes?: ServerResult['excludedRoutes']
  runtime_version?: ServerResult['runtimeVersion']
  scale?: ServerResult['scale']
}

type HashedFunctionFile = FunctionUploadFile & { hash: string; relname: string }

const getFunctionZips = async ({
  command,
  directories,
  functionsConfig,
  manifestPath,
  rootDir,
  skipFunctionsCache,
  statusCb,
  tmpDir,
}: {
  command: BaseCommand
  directories: string[]
  functionsConfig?: FunctionsConfig | undefined
  manifestPath?: string | undefined
  rootDir?: string | undefined
  skipFunctionsCache?: boolean | undefined
  statusCb: StatusCallback
  tmpDir: string
}): Promise<FunctionResult[]> => {
  statusCb({
    type: 'functions-manifest',
    msg: 'Looking for a functions cache...',
    phase: 'start',
  })

  if (manifestPath) {
    try {
      const { functions, timestamp } = JSON.parse(await readFile(manifestPath, 'utf-8')) as {
        functions: FunctionResult[]
        timestamp: number
      }
      const manifestAge = Date.now() - timestamp

      if (manifestAge > MANIFEST_FILE_TTL) {
        throw new Error('Manifest expired')
      }

      statusCb({
        type: 'functions-manifest',
        msg: 'Deploying functions from cache (use --skip-functions-cache to override)',
        phase: 'stop',
      })

      return functions
    } catch {
      statusCb({
        type: 'functions-manifest',
        msg: 'Ignored invalid or expired functions cache',
        phase: 'stop',
      })
    }
  } else {
    const msg = skipFunctionsCache
      ? 'Ignoring functions cache (use without --skip-functions-cache to change)'
      : 'No cached functions were found'

    statusCb({
      type: 'functions-manifest',
      msg,
      phase: 'stop',
    })
  }

  return await zipFunctions(directories, tmpDir, {
    basePath: rootDir,
    configFileDirectories: [command.getPathInProject(INTERNAL_FUNCTIONS_FOLDER)],
    config: functionsConfig,
  })
}

// @netlify/build only takes boolean flags.
const toBuildFeatureFlags = (featureFlags: FeatureFlags = {}): Record<string, boolean> =>
  Object.fromEntries(Object.entries(featureFlags).map(([name, value]) => [name, value === true]))

const getServerBundle = async ({
  featureFlags,
  packagePath,
  rootDir,
  serverConfig,
  serverManifestPath,
  tmpDir,
}: {
  featureFlags?: FeatureFlags | undefined
  packagePath?: string | undefined
  rootDir?: string | undefined
  serverConfig?: NetlifyServerConfig | undefined
  serverManifestPath?: string | undefined
  tmpDir: string
}): Promise<ServerResult | undefined> => {
  if (serverManifestPath) {
    try {
      const { server, timestamp } = JSON.parse(await readFile(serverManifestPath, 'utf-8')) as {
        server?: ServerResult
        timestamp: number
      }

      if (server && Date.now() - timestamp <= MANIFEST_FILE_TTL) {
        return server
      }
    } catch {
      // An unusable manifest is no different from not having one: the server is
      // rebuilt below.
    }
  }

  const serverEntry = rootDir
    ? await getServerEntry({ buildDir: rootDir, featureFlags: toBuildFeatureFlags(featureFlags), packagePath })
    : undefined

  if (serverEntry === undefined) {
    return undefined
  }

  return await zipServer(serverEntry.entryPath, join(tmpDir, 'server'), { basePath: rootDir, config: serverConfig })
}

const trafficRulesConfig = (trafficRules?: TrafficRules) => {
  if (!trafficRules) {
    return
  }

  return {
    action: {
      type: trafficRules?.action?.type,
      config: {
        rate_limit_config: {
          algorithm: trafficRules?.action?.config?.rateLimitConfig?.algorithm,
          window_size: trafficRules?.action?.config?.rateLimitConfig?.windowSize,
          window_limit: trafficRules?.action?.config?.rateLimitConfig?.windowLimit,
        },
        aggregate: trafficRules?.action?.config?.aggregate,
        to: trafficRules?.action?.config?.to,
      },
    },
  }
}

const toFunctionConfigPayload = (func: FunctionResult) => ({
  display_name: func.displayName,
  excluded_routes: func.excludedRoutes,
  generator: func.generator,
  memory: func.memory,
  region: func.region,
  routes: func.routes,
  build_data: func.buildData,
  priority: func.priority,
  traffic_rules: trafficRulesConfig(func.trafficRules),
  vcpu: func.vcpu,
})

type FunctionConfigPayload = ReturnType<typeof toFunctionConfigPayload>

const hashFns = async (
  command: BaseCommand,
  directories: string[],
  {
    concurrentHash,
    featureFlags,
    functionsConfig,
    hashAlgorithm = 'sha256',
    manifestPath,
    packagePath,
    rootDir,
    serverConfig,
    serverManifestPath,
    skipFunctionsCache,
    statusCb,
    tmpDir,
  }: {
    concurrentHash?: number
    featureFlags?: FeatureFlags | undefined
    functionsConfig?: FunctionsConfig | undefined
    hashAlgorithm?: string | undefined
    manifestPath?: string | undefined
    packagePath?: string | undefined
    rootDir?: string | undefined
    serverConfig?: NetlifyServerConfig | undefined
    serverManifestPath?: string | undefined
    skipFunctionsCache?: boolean | undefined
    statusCb: StatusCallback
    tmpDir: string
  },
): Promise<{
  functionSchedules?: { name: string; cron: string }[] | undefined
  functions: Record<string, string>
  functionsWithNativeModules: FunctionResult[]
  fnShaMap?: Record<string, HashedFunctionFile[]> | undefined
  fnConfig?: Record<string, FunctionConfigPayload> | undefined
  server?: ServerPayload | undefined
  serverShaMap?: Record<string, ServerUploadFile[]> | undefined
}> => {
  const [functionZips, serverBundle] = await Promise.all([
    directories.length === 0
      ? []
      : getFunctionZips({
          command,
          directories,
          functionsConfig,
          manifestPath,
          rootDir,
          skipFunctionsCache,
          statusCb,
          tmpDir,
        }),
    getServerBundle({ featureFlags, packagePath, rootDir, serverConfig, serverManifestPath, tmpDir }),
  ])

  if (directories.length === 0 && serverBundle === undefined) {
    return { functions: {}, functionsWithNativeModules: [] }
  }

  // ZISI's in-memory FunctionResult only nests bootstrap/runtime version into
  // buildData when writing the manifest cache. Reconstruct it for direct-zip paths.
  for (const func of functionZips) {
    if (!func.buildData) {
      func.buildData = {
        bootstrapVersion: func.bootstrapVersion,
        runtimeAPIVersion: func.runtimeAPIVersion,
      }
    }
  }

  const fileObjs = functionZips.map(
    ({
      buildData,
      displayName,
      generator,
      invocationMode,
      path: functionPath,
      priority,
      runtime,
      runtimeVersion,
      timeout,
      trafficRules,
    }) => ({
      filepath: functionPath,
      root: tmpDir,
      relname: path.relative(tmpDir, functionPath),
      basename: path.basename(functionPath),
      extname: path.extname(functionPath),
      type: 'file',
      assetType: 'function',
      normalizedPath: path.basename(functionPath, path.extname(functionPath)),
      runtime: runtimeVersion ?? runtime,
      displayName,
      generator,
      invocationMode,
      timeout,
      buildData,
      priority,
      trafficRules,
    }),
  )
  const fnConfig = Object.fromEntries(
    functionZips
      .filter((func) =>
        Boolean(
          func.displayName ||
          func.generator ||
          func.routes ||
          func.buildData ||
          func.priority ||
          func.trafficRules ||
          func.region ||
          func.memory ||
          func.vcpu,
        ),
      )
      .map((func) => [func.name, toFunctionConfigPayload(func)]),
  )
  const functionSchedules = functionZips
    .map(({ name, schedule }) => schedule && { name, cron: schedule })
    .filter((schedule): schedule is { name: string; cron: string } => schedule !== '' && schedule !== undefined)
  const functionsWithNativeModules = functionZips.filter(
    ({ nativeNodeModules }) => nativeNodeModules !== undefined && Object.keys(nativeNodeModules).length !== 0,
  )

  const functionStream = Readable.from(fileObjs)

  const hasher = hasherCtor({ concurrentHash, hashAlgorithm })

  // Written to by manifestCollector
  // normalizedPath: hash (wanted by deploy API)
  const functions: Record<string, string> = {}
  // hash: [fileObj, fileObj, fileObj]
  const fnShaMap: Record<string, HashedFunctionFile[]> = {}
  const manifestCollector = manifestCollectorCtor(functions, fnShaMap, { statusCb })

  await pipeline([functionStream, hasher, manifestCollector])

  const { server, serverShaMap } = await hashServer(serverBundle, { concurrentHash, hashAlgorithm, statusCb, tmpDir })

  return { functionSchedules, functions, functionsWithNativeModules, fnShaMap, fnConfig, server, serverShaMap }
}

// A deploy has at most one server, so it is declared on its own rather than in a
// map keyed by name. It still goes through the same hashing pipeline, so the
// upload flow can treat it like any other artifact.
const hashServer = async (
  serverBundle: ServerResult | undefined,
  {
    concurrentHash,
    hashAlgorithm,
    statusCb,
    tmpDir,
  }: { concurrentHash?: number; hashAlgorithm: string; statusCb: StatusCallback; tmpDir: string },
): Promise<{ server?: ServerPayload; serverShaMap?: Record<string, ServerUploadFile[]> }> => {
  if (!serverBundle) {
    return {}
  }

  const fileObj = {
    filepath: serverBundle.path,
    root: tmpDir,
    relname: path.relative(tmpDir, serverBundle.path),
    basename: path.basename(serverBundle.path),
    extname: path.extname(serverBundle.path),
    type: 'file',
    assetType: 'server',
    normalizedPath: path.basename(serverBundle.path, path.extname(serverBundle.path)),
  }

  const servers: Record<string, string> = {}
  const serverShaMap: Record<string, (ServerUploadFile & { relname: string })[]> = {}

  await pipeline([
    Readable.from([fileObj]),
    hasherCtor({ concurrentHash, hashAlgorithm }),
    manifestCollectorCtor(servers, serverShaMap, { statusCb }),
  ])

  const { excludedRoutes, generator, instanceSize, region, routes, runtimeVersion, scale } = serverBundle
  const server: ServerPayload = {
    sha: Object.values(servers)[0],
    ...(generator === undefined ? {} : { generator }),
    ...(region === undefined ? {} : { region }),
    ...(instanceSize === undefined ? {} : { instance_size: instanceSize }),
    ...(routes === undefined ? {} : { routes }),
    ...(excludedRoutes === undefined ? {} : { excluded_routes: excludedRoutes }),
    ...(runtimeVersion === undefined ? {} : { runtime_version: runtimeVersion }),
    ...(scale === undefined ? {} : { scale }),
  }

  return { server, serverShaMap }
}

export default hashFns

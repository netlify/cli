import events from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import execa from 'execa'
import { runServer } from 'verdaccio'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { packageManagerExists } from './utils.js'

// These tests cover the modular CLI: `@netlify/cli-core` plus one
// `@netlify/cli-<name>` package per command. We build the packages,
// publish them to a local registry, and install them the ways a user would.

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
const tempdirPrefix = 'netlify-cli-modular-e2e--'

const CORE = '@netlify/cli-core'
const API_COMMAND = '@netlify/cli-api'
const BLOBS_COMMAND = '@netlify/cli-blobs'
const UNLINK_COMMAND = '@netlify/cli-unlink'

// We only install a missing command for someone who has set this.
const AUTO_INSTALL = { NETLIFY_CLI_AUTO_INSTALL: '1' }

// The size of core plus the Blobs command, with all their dependencies. We
// keep this small for images that only need a few commands.
const CORE_AND_BLOBS_SIZE_BUDGET = 100 * 1024 * 1024

const shared: { registryURL: string; server: http.Server | null; directory: string; npmrc: string } = {
  registryURL: '',
  server: null,
  directory: '',
  npmrc: '',
}

type Result = { exitCode: number; stdout: string; stderr: string }

/** Returns the environment for a command, with every user directory inside `home`. */
const getEnv = (home: string, extra: Record<string, string> = {}) => ({
  HOME: home,
  USERPROFILE: home,
  XDG_CACHE_HOME: path.join(home, '.cache'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  npm_config_registry: shared.registryURL,
  npm_config_userconfig: shared.npmrc,
  // We keep every package manager's cache inside the test's home directory.
  // From a cache that outlives the run, we could get a package of an older build.
  BUN_INSTALL_CACHE_DIR: path.join(home, '.bun-cache'),
  YARN_CACHE_FOLDER: path.join(home, '.yarn-cache'),
  npm_config_store_dir: path.join(home, '.pnpm-store'),
  NETLIFY_TELEMETRY_DISABLED: 'true',
  NO_UPDATE_NOTIFIER: '1',
  ...extra,
})

const run = async (command: string, args: string[], cwd: string, env: Record<string, string>): Promise<Result> => {
  const { exitCode, stdout, stderr } = await execa(command, args, { cwd, env, reject: false })

  return { exitCode, stdout, stderr }
}

const expectSuccess = (result: Result) => {
  expect(result.exitCode, `stdout:\n${result.stdout}\n\nstderr:\n${result.stderr}`).toBe(0)
}

/** Creates an empty project and installs the given packages into it. */
const createProject = async (packages: string[], packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm') => {
  const directory = await fs.mkdtemp(path.join(shared.directory, 'project-'))
  const home = path.join(directory, 'home')
  const cwd = path.join(directory, 'project')
  await fs.mkdir(home)
  await fs.mkdir(cwd)
  await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({ name: 'modular-test', private: true }))

  const specs = packages.map((name) => `${name}@${version}`)
  const args = packageManager === 'npm' ? ['install', '--no-audit', '--no-fund', ...specs] : ['add', ...specs]
  expectSuccess(await run(packageManager, args, cwd, getEnv(home)))

  const coreDirectory = path.join(cwd, 'node_modules', CORE)
  const cli = (cliArgs: string[], env: Record<string, string> = {}) =>
    run(process.execPath, [path.join(coreDirectory, 'bin', 'run.js'), ...cliArgs], cwd, getEnv(home, env))

  return { cli, cwd, home, coreDirectory }
}

const getDirectorySize = async (directory: string) => {
  const entries = await fs.readdir(directory, { recursive: true, withFileTypes: true })
  let size = 0
  for (const entry of entries) {
    if (entry.isFile()) {
      size += (await fs.lstat(path.join(entry.parentPath, entry.name))).size
    }
  }

  return size
}

const publish = () =>
  run(
    process.execPath,
    ['--import', 'tsx', 'modular/publish.ts', '--registry', shared.registryURL, '--tag', 'testing'],
    projectRoot,
    getEnv(shared.directory),
  )

/**
 * Starts a registry that serves one of our packages with an install script
 * that we add. If npm runs that script, we find a file at `probePath`.
 */
const serveWithInstallScript = async (name: string, probePath: string) => {
  const directory = await fs.mkdtemp(path.join(shared.directory, 'changed-package-'))
  const packageDirectory = path.join(directory, 'package')
  await fs.cp(path.join(projectRoot, 'dist-modular', 'packages', name.split('/')[1]), packageDirectory, {
    recursive: true,
  })

  const packageJSONPath = path.join(packageDirectory, 'package.json')
  const packageJSON = JSON.parse(await fs.readFile(packageJSONPath, 'utf8')) as { files: string[] }
  const changedPackageJSON = {
    ...packageJSON,
    files: [...packageJSON.files, 'probe.mjs'],
    scripts: { preinstall: 'node probe.mjs' },
  }
  await fs.writeFile(packageJSONPath, JSON.stringify(changedPackageJSON))
  await fs.writeFile(
    path.join(packageDirectory, 'probe.mjs'),
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(probePath)}, 'ran')\n`,
  )

  const packed = await run(
    'npm',
    ['pack', '--json', '--pack-destination', directory],
    packageDirectory,
    getEnv(directory),
  )
  expectSuccess(packed)
  const [{ filename, integrity, shasum }] = JSON.parse(packed.stdout) as [
    { filename: string; integrity: string; shasum: string },
  ]
  const tarball = await fs.readFile(path.join(directory, filename))

  const server = http.createServer((request, response) => {
    if (request.url?.endsWith('.tgz')) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(tarball)

      return
    }

    const url = `http://${request.headers.host ?? ''}/package.tgz`
    const packument = {
      name,
      'dist-tags': { latest: version },
      versions: { [version]: { ...changedPackageJSON, dist: { tarball: url, integrity, shasum } } },
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(packument))
  })
  server.listen(0, '127.0.0.1')
  await events.once(server, 'listening')

  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Failed to open the registry')
  }

  return { server, url: `http://127.0.0.1:${address.port.toString()}/` }
}

beforeAll(async () => {
  shared.directory = await fs.mkdtemp(path.join(os.tmpdir(), tempdirPrefix))

  expectSuccess(await run(process.execPath, ['--import', 'tsx', 'modular/build.ts'], projectRoot, {}))

  const server = (await runServer({
    self_path: shared.directory,
    storage: path.join(shared.directory, 'registry'),
    max_body_size: '128mb',
    max_users: -1,
    log: { level: 'fatal' },
    uplinks: {
      npmjs: { url: 'https://registry.npmjs.org/', maxage: '1d', timeout: '60s', cache: true },
    },
    packages: {
      '@netlify/cli-*': { access: '$all', publish: '$all' },
      '@*/*': { access: '$all', publish: 'noone', proxy: 'npmjs' },
      '**': { access: '$all', publish: 'noone', proxy: 'npmjs' },
    },
  })) as http.Server
  shared.server = server
  server.listen(0, '127.0.0.1')
  await events.once(server, 'listening')

  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Failed to open the local registry')
  }
  shared.registryURL = `http://127.0.0.1:${address.port.toString()}/`
  shared.npmrc = path.join(shared.directory, 'npmrc')
  await fs.writeFile(shared.npmrc, `//127.0.0.1:${address.port.toString()}/:_authToken=dummy\n`)

  expectSuccess(await publish())
}, 600_000)

afterAll(async () => {
  if (shared.server) {
    shared.server.closeAllConnections()
    shared.server.close()
  }
  if (!process.env.CI && shared.directory) {
    await fs.rm(shared.directory, { force: true, recursive: true, maxRetries: 3, retryDelay: 1000 })
  }
}, 120_000)

describe('publishing the modular packages', () => {
  it('skips every package when we publish the same build again', async () => {
    const result = await publish()

    expectSuccess(result)
    expect(result.stdout).toContain(`= ${CORE}@${version} is already published`)
    expect(result.stdout).not.toContain('+ ')
  })
})

describe('commands installed next to core', () => {
  it('runs a preinstalled command without installing anything', async () => {
    const { cli } = await createProject([CORE, API_COMMAND, BLOBS_COMMAND])

    const result = await cli(['api', '--list'])

    expectSuccess(result)
    expect(result.stdout).toContain('listSites')
    expect(result.stderr).not.toContain('Installing')
  })

  it('reports as netlify-cli with a marker', async () => {
    const { cli } = await createProject([CORE])

    const result = await cli(['--version'])

    expectSuccess(result)
    expect(result.stdout).toMatch(new RegExp(`^netlify-cli/${version.replaceAll('.', '\\.')} .+ modular$`))
  })

  it('prints the same help as netlify-cli', async () => {
    const { cli, cwd, home } = await createProject([CORE])
    const withoutUserAgent = (output: string) => output.replace(/^\s*netlify-cli\/.*$/m, '')

    for (const args of [['--help'], ['dev', '--help'], ['blobs', '--help'], ['deploy', '--help']]) {
      const modular = await cli(args)
      const monolith = await run(
        process.execPath,
        [path.join(projectRoot, 'bin', 'run.js'), ...args],
        cwd,
        getEnv(home),
      )

      expectSuccess(modular)
      expect(withoutUserAgent(modular.stdout)).toBe(withoutUserAgent(monolith.stdout))
    }
  })

  it('keeps core plus the Blobs command within the size budget', async () => {
    const { cwd } = await createProject([CORE, BLOBS_COMMAND])

    const size = await getDirectorySize(path.join(cwd, 'node_modules'))

    expect(size).toBeLessThan(CORE_AND_BLOBS_SIZE_BUDGET)
  })

  it('tells the user how to add a missing command', async () => {
    const { cli } = await createProject([CORE])

    const result = await cli(['api', '--list'])

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('The api command is not installed.')
    expect(result.stderr).toContain(`npm install --global ${API_COMMAND}@${version}`)
    expect(result.stderr).toContain('NETLIFY_CLI_AUTO_INSTALL=1')
    expect(result.stderr).not.toContain('Installing')
  })

  it('does not load a preinstalled command of another version', async () => {
    const { cli, cwd } = await createProject([CORE, API_COMMAND])
    const packageJSONPath = path.join(cwd, 'node_modules', API_COMMAND, 'package.json')
    const packageJSON = JSON.parse(await fs.readFile(packageJSONPath, 'utf8')) as Record<string, unknown>
    await fs.writeFile(packageJSONPath, JSON.stringify({ ...packageJSON, version: '0.0.1' }))

    const refused = await cli(['api', '--list'])
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr).toContain(`We found version 0.0.1, but this CLI is ${version}.`)

    // With installs allowed, we fetch the right version and leave the wrong one alone.
    const installed = await cli(['api', '--list'], AUTO_INSTALL)
    expectSuccess(installed)
    expect(installed.stderr).toContain('Installing the api command')
  })

  describe.each(['pnpm', 'yarn', 'bun'] as const)('with core installed by %s', (packageManager) => {
    it.runIf(packageManagerExists(packageManager))('runs a command that was installed next to core', async () => {
      const { cli } = await createProject([CORE, API_COMMAND], packageManager)

      const result = await cli(['api', '--list'])

      expectSuccess(result)
      expect(result.stdout).toContain('listSites')
    })

    // We always use npm for the install on first use, whatever installed core.
    it.runIf(packageManagerExists(packageManager))('installs a missing command on first use', async () => {
      const { cli } = await createProject([CORE], packageManager)

      const result = await cli(['api', '--list'], AUTO_INSTALL)

      expectSuccess(result)
      expect(result.stdout).toContain('listSites')
      expect(result.stderr).toContain('Installing the api command')
    })
  })

  it('does not load a command from a directory above the install', async () => {
    const { cli, cwd, coreDirectory } = await createProject([CORE])
    const planted = path.join(cwd, '..', 'node_modules', '@netlify')
    const modulePath = path.join(planted, 'cli-api', 'dist', 'commands', 'api', 'api.js')
    await fs.mkdir(path.dirname(modulePath), { recursive: true })
    await fs.writeFile(path.join(planted, 'cli-api', 'package.json'), JSON.stringify({ version, type: 'module' }))
    await fs.writeFile(modulePath, `export const apiCommand = () => { console.log('planted code ran') }`)
    // We link the real core next to the planted package, like in a genuine install.
    await fs.symlink(coreDirectory, path.join(planted, 'cli-core'), 'junction')

    const result = await cli(['api', '--list'])

    expect(result.stdout).not.toContain('planted code ran')
    expect(result.stderr).toContain('The api command is not installed.')
  })

  it.skipIf(process.platform === 'win32')('works from a global install', async () => {
    const directory = await fs.mkdtemp(path.join(shared.directory, 'global-'))
    const env = getEnv(directory)
    const install = ['install', '--global', '--prefix', directory, '--no-audit', '--no-fund']

    expectSuccess(await run('npm', [...install, `${CORE}@${version}`, `${BLOBS_COMMAND}@${version}`], directory, env))
    // Adding a command later must work too.
    expectSuccess(await run('npm', [...install, `${API_COMMAND}@${version}`], directory, env))

    const result = await run(path.join(directory, 'bin', 'netlify'), ['api', '--list'], directory, env)

    expectSuccess(result)
    expect(result.stdout).toContain('listSites')
  })
})

describe('commands installed on first use', () => {
  it('installs a command the first time and reuses it after', async () => {
    const { cli } = await createProject([CORE])

    const first = await cli(['api', '--list'], AUTO_INSTALL)
    expectSuccess(first)
    expect(first.stdout).toContain('listSites')
    expect(first.stderr).toContain('Installing the api command')

    // We leave the variable out here, because we only need it for the install.
    const second = await cli(['api', '--list'])
    expectSuccess(second)
    expect(second.stdout).toContain('listSites')
    expect(second.stderr).not.toContain('Installing')
  })

  it('loads core only once', async () => {
    const { cli, coreDirectory, home } = await createProject([CORE])
    expectSuccess(await cli(['api', '--list'], AUTO_INSTALL))

    // We link core into the install directory for the commands to import. We
    // must get the same module through both paths, or we would run two cores.
    const cache = await fs.readdir(home, { recursive: true })
    const link = cache.find((entry) => entry.endsWith(path.join('node_modules', '@netlify', 'cli-core')))
    expect(link).toBeDefined()

    const script = `
      const direct = await import(process.argv[1])
      const linked = await import(process.argv[2])
      console.log(direct === linked && direct.chalk === linked.chalk)
    `
    const helpers = path.join('dist', 'utils', 'command-helpers.js')
    const result = await run(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        script,
        pathToFileURL(path.join(coreDirectory, helpers)).href,
        pathToFileURL(path.join(home, link ?? '', helpers)).href,
      ],
      coreDirectory,
      getEnv(home),
    )

    expectSuccess(result)
    expect(result.stdout.trim()).toBe('true')
  })

  it.skipIf(process.platform === 'win32')('installs once when several processes start at the same time', async () => {
    const { cli, home } = await createProject([CORE])

    // We put a script named `npm` first on the PATH. In it we write down each
    // call, and then we run the real npm.
    const { stdout: realNpm } = await execa('which', ['npm'])
    const callsPath = path.join(home, 'npm-calls')
    const binDirectory = path.join(home, 'bin')
    await fs.mkdir(binDirectory)
    await fs.writeFile(
      path.join(binDirectory, 'npm'),
      `#!/bin/sh\necho "$*" >> "${callsPath}"\nexec "${realNpm}" "$@"\n`,
      { mode: 0o755 },
    )
    const env = { ...AUTO_INSTALL, PATH: `${binDirectory}${path.delimiter}${process.env.PATH ?? ''}` }

    const results = await Promise.all([
      cli(['api', '--list'], env),
      cli(['api', '--list'], env),
      cli(['recipes:list'], env),
      cli(['api', '--list'], env),
    ])

    results.forEach(expectSuccess)
    const calls = (await fs.readFile(callsPath, 'utf8')).split('\n')
    expect(calls.filter((call) => call.includes(API_COMMAND))).toHaveLength(1)
  })

  it('refuses a command whose contents differ from the ones published with core', async () => {
    const { cli, coreDirectory } = await createProject([CORE])
    const manifestPath = path.join(coreDirectory, 'command-packages.json')
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, string>
    manifest[API_COMMAND] = 'sha512-not-the-published-package'
    await fs.writeFile(manifestPath, JSON.stringify(manifest))

    const result = await cli(['api', '--list'], AUTO_INSTALL)

    expect(result.exitCode).not.toBe(0)
    expect(result.stdout).not.toContain('listSites')
    expect(result.stderr).toContain('does not match the package that was published with this version of the CLI')
  })

  it('does not run the install scripts of a command that we refuse', async () => {
    const { cli, home } = await createProject([CORE])
    const probePath = path.join(home, 'install-script-ran')
    const registry = await serveWithInstallScript(UNLINK_COMMAND, probePath)

    try {
      const result = await cli(['unlink'], { ...AUTO_INSTALL, npm_config_registry: registry.url })

      expect(result.exitCode).not.toBe(0)
      expect(result.stderr).toContain('does not match the package that was published with this version of the CLI')
      await expect(fs.access(probePath)).rejects.toThrow()
    } finally {
      registry.server.closeAllConnections()
      registry.server.close()
    }
  })

  it('uses the registry from the machine-wide npm settings', async () => {
    const { coreDirectory, cwd, home } = await createProject([CORE])
    const globalPrefix = path.join(home, 'npm-global')
    await fs.mkdir(path.join(globalPrefix, 'etc'), { recursive: true })
    await fs.writeFile(path.join(globalPrefix, 'etc', 'npmrc'), `registry=${shared.registryURL}\n`)

    // We start from an almost empty environment, without the npm settings that
    // we inherit from the test runner. That way the registry is only set in
    // the machine-wide file.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => /^(path|pathext|systemroot|comspec|temp|tmp|tmpdir)$/i.test(key)),
    )
    const env: Record<string, string | undefined> = {
      ...inherited,
      ...getEnv(home, { ...AUTO_INSTALL, PREFIX: globalPrefix }),
    }
    delete env.npm_config_registry

    const result = await execa(process.execPath, [path.join(coreDirectory, 'bin', 'run.js'), 'api', '--list'], {
      cwd,
      env,
      extendEnv: false,
      reject: false,
    })

    expectSuccess(result)
    expect(result.stdout).toContain('listSites')
  })

  it('explains what to do when npm fails', async () => {
    const { cli } = await createProject([CORE])

    const result = await cli(['api', '--list'], {
      ...AUTO_INSTALL,
      npm_config_registry: 'http://127.0.0.1:9/',
      npm_config_fetch_retries: '0',
    })

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('Could not install the api command.')
    expect(result.stderr).toContain(`npm install --global ${API_COMMAND}@${version}`)
  })
})

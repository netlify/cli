import { existsSync, realpathSync } from 'fs'
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { installCommandPackage } from '../../../../src/lib/modular/install.js'
import { getPackageDirectory, isInstalled } from '../../../../src/lib/modular/locate.js'
import { IntegrityError } from '../../../../src/lib/modular/verify.js'

const VERSION = '1.2.3'
const FUNCTIONS = '@netlify/cli-functions'
const DEV = '@netlify/cli-dev'

const manifest = {
  [FUNCTIONS]: 'sha512-functions',
  [DEV]: 'sha512-dev',
}

type Locked = Record<string, { version: string; integrity: string }>

/** Stands in for `npm install`. It writes the files that we read after a real install. */
const createFakeNpm = (locked: Locked) => {
  const calls: string[] = []

  const npmInstall = async (prefix: string, spec: string) => {
    calls.push(spec)
    const packages: Record<string, object> = {}
    for (const [name, entry] of Object.entries(locked)) {
      const directory = join(prefix, 'node_modules', name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'package.json'), JSON.stringify({ name, version: entry.version }))
      packages[`node_modules/${name}`] = entry
    }
    packages['node_modules/chalk'] = { version: '6.0.0', integrity: 'sha512-chalk' }
    await writeFile(join(prefix, 'node_modules', '.package-lock.json'), JSON.stringify({ packages }))
  }

  return { calls, npmInstall }
}

const goodInstall: Locked = {
  [FUNCTIONS]: { version: VERSION, integrity: 'sha512-functions' },
  [DEV]: { version: VERSION, integrity: 'sha512-dev' },
}

describe('installCommandPackage', () => {
  let directory: string
  let coreDirectory: string
  let installDirectory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'netlify-cli-install-'))
    coreDirectory = join(directory, 'core')
    installDirectory = join(directory, 'cache', `${VERSION}-abc`)
    await mkdir(coreDirectory)
  })

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true })
  })

  const install = (npmInstall: (prefix: string, spec: string) => Promise<void>, packageName = FUNCTIONS) =>
    installCommandPackage({ coreDirectory, installDirectory, manifest, packageName, version: VERSION, npmInstall })

  test('installs the exact version and marks the package and the commands it needs', async () => {
    const { calls, npmInstall } = createFakeNpm(goodInstall)

    await install(npmInstall)

    expect(calls).toEqual([`${FUNCTIONS}@${VERSION}`])
    expect(isInstalled(installDirectory, FUNCTIONS)).toBe(true)
    expect(isInstalled(installDirectory, DEV)).toBe(true)
  })

  test('links the running core where a command finds it by name, outside the npm prefix', async () => {
    const { npmInstall } = createFakeNpm(goodInstall)

    await install(npmInstall)

    const link = join(installDirectory, 'node_modules', '@netlify', 'cli-core')
    expect(realpathSync(link)).toBe(realpathSync(coreDirectory))
    expect(getPackageDirectory(installDirectory, FUNCTIONS).startsWith(join(installDirectory, 'packages'))).toBe(true)
  })

  test('does not run npm again for a package that is already installed', async () => {
    const { calls, npmInstall } = createFakeNpm(goodInstall)

    await install(npmInstall)
    await install(npmInstall)
    await install(npmInstall, DEV)

    expect(calls).toHaveLength(1)
  })

  test('runs npm once when several processes ask for the same package at the same time', async () => {
    const { calls, npmInstall } = createFakeNpm(goodInstall)

    await Promise.all([install(npmInstall), install(npmInstall), install(npmInstall)])

    expect(calls).toHaveLength(1)
  })

  test('refuses a package whose contents differ from the ones published with core', async () => {
    const { npmInstall } = createFakeNpm({
      ...goodInstall,
      [DEV]: { version: VERSION, integrity: 'sha512-something-else' },
    })

    await expect(install(npmInstall)).rejects.toThrow(IntegrityError)

    expect(isInstalled(installDirectory, FUNCTIONS)).toBe(false)
    expect(existsSync(join(installDirectory, 'packages'))).toBe(false)
  })

  test('creates the prefix again for a caller that waited on an install that failed the check', async () => {
    const fake = createFakeNpm({ ...goodInstall, [DEV]: { version: VERSION, integrity: 'sha512-something-else' } })
    const prefixExisted: boolean[] = []
    const npmInstall = async (prefix: string, spec: string) => {
      prefixExisted.push(existsSync(prefix))
      await fake.npmInstall(prefix, spec)
    }

    const results = await Promise.allSettled([install(npmInstall), install(npmInstall)])

    expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    expect(prefixExisted).toEqual([true, true])
  })

  test('refuses a package with another version', async () => {
    const { npmInstall } = createFakeNpm({
      ...goodInstall,
      [FUNCTIONS]: { version: '9.9.9', integrity: 'sha512-functions' },
    })

    await expect(install(npmInstall)).rejects.toThrow(IntegrityError)
  })

  test('fails when npm did not install the package we asked for', async () => {
    const { npmInstall } = createFakeNpm({ [DEV]: goodInstall[DEV] })

    await expect(install(npmInstall)).rejects.toThrow(`npm did not install ${FUNCTIONS}.`)

    expect(isInstalled(installDirectory, FUNCTIONS)).toBe(false)
  })

  test('refuses a package that is not in the manifest without running npm', async () => {
    const { calls, npmInstall } = createFakeNpm(goodInstall)

    await expect(install(npmInstall, '@netlify/cli-unknown')).rejects.toThrow(/is not a command package/)

    expect(calls).toEqual([])
  })
})

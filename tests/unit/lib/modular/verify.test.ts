import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { IntegrityError, verifyInstalledPackages } from '../../../../src/lib/modular/verify.js'

const VERSION = '1.2.3'
const FUNCTIONS = '@netlify/cli-functions'
const DEV = '@netlify/cli-dev'

const manifest = {
  version: VERSION,
  packages: {
    [FUNCTIONS]: { integrity: 'sha512-functions' },
    [DEV]: { integrity: 'sha512-dev' },
  },
}

describe('verifyInstalledPackages', () => {
  let prefix: string

  beforeEach(async () => {
    prefix = await mkdtemp(join(tmpdir(), 'netlify-cli-verify-'))
    await mkdir(join(prefix, 'node_modules'))
  })

  afterEach(async () => {
    await rm(prefix, { force: true, recursive: true })
  })

  test('checks command packages that npm nested under another package', async () => {
    const packages = {
      [`node_modules/${FUNCTIONS}`]: { version: VERSION, integrity: 'sha512-functions' },
      [`node_modules/${FUNCTIONS}/node_modules/${DEV}`]: { version: VERSION, integrity: 'sha512-tampered' },
    }
    await writeFile(join(prefix, 'node_modules', '.package-lock.json'), JSON.stringify({ packages }))

    await expect(verifyInstalledPackages(prefix, manifest, VERSION)).rejects.toThrow(IntegrityError)
  })

  test('falls back to the visible lockfile', async () => {
    const packages = { [`node_modules/${DEV}`]: { version: VERSION, integrity: 'sha512-dev' } }
    await writeFile(join(prefix, 'package-lock.json'), JSON.stringify({ packages }))

    await expect(verifyInstalledPackages(prefix, manifest, VERSION)).resolves.toEqual([DEV])
  })

  test('fails when npm left no record of what it installed', async () => {
    await expect(verifyInstalledPackages(prefix, manifest, VERSION)).rejects.toThrow(IntegrityError)
  })
})

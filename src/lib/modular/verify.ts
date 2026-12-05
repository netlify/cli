// We check here that the command packages npm installed are the ones we
// published together with this core.
import { readFile } from 'fs/promises'
import { join } from 'path'

import type { Manifest } from './contract.js'

type LockedPackage = { version?: string; integrity?: string }
type Lockfile = { packages?: Record<string, LockedPackage> }

/** We throw this when an installed command package is not the one we published. */
export class IntegrityError extends Error {}

const readLockfile = async (prefix: string): Promise<Lockfile> => {
  for (const path of [join(prefix, 'node_modules', '.package-lock.json'), join(prefix, 'package-lock.json')]) {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as Lockfile
    } catch {
      // We try the next file.
    }
  }

  throw new IntegrityError('npm did not record what it installed, so we could not check the command packages.')
}

/**
 * Checks every command package that npm installed against the manifest that
 * ships with core. Returns the names of the packages that passed.
 */
export const verifyInstalledPackages = async (prefix: string, manifest: Manifest, version: string) => {
  const { packages = {} } = await readLockfile(prefix)
  const verified: string[] = []

  for (const [path, entry] of Object.entries(packages)) {
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const expected = manifest.packages[name]
    if (!expected) {
      continue
    }

    if (entry.version !== version || entry.integrity !== expected.integrity) {
      throw new IntegrityError(
        `${name}@${entry.version ?? 'unknown'} does not match the package that was published with this version of the CLI.`,
      )
    }
    verified.push(name)
  }

  return verified
}

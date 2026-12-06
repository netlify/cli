// We work out here where a command package can be on disk. It is either next
// to core, where someone installed it, or in our own install directory.
import { createHash } from 'crypto'
import { existsSync, realpathSync } from 'fs'
import { readFile } from 'fs/promises'
import { createRequire } from 'module'
import { basename, dirname, join } from 'path'

import { getPathInCache } from '../settings.js'

import { CORE_PACKAGE } from './contract.js'

/**
 * Finds a package in the `node_modules` directories that core itself is in, and
 * returns its directory. We don't let Node.js resolve it, because that search
 * also covers every directory above the install, where someone else may be
 * able to write.
 */
export const findNextTo = (coreDirectory: string, packageName: string) => {
  let directory = realpathSync(coreDirectory)
  let parent = dirname(directory)

  // The root of the disk is its own parent, and that is where we stop.
  while (parent !== directory) {
    if (basename(parent) === 'node_modules' && existsSync(join(parent, packageName, 'package.json'))) {
      // We return the real path, because the imports of the package are
      // resolved from there when we load it.
      return realpathSync(join(parent, packageName))
    }
    directory = parent
    parent = dirname(directory)
  }

  return null
}

/** Tells whether a package in this directory would import the core that is running. */
const resolvesToCore = (coreDirectory: string, directory: string) => {
  try {
    const corePackageJSON = createRequire(join(directory, 'package.json')).resolve(`${CORE_PACKAGE}/package.json`)

    return realpathSync(dirname(corePackageJSON)) === realpathSync(coreDirectory)
  } catch {
    return false
  }
}

/**
 * Finds a command package that someone installed next to core, and reads its
 * version. We skip one that would import another copy of core, because the CLI
 * must run with one.
 */
export const findSiblingCommand = async (coreDirectory: string, packageName: string) => {
  const directory = findNextTo(coreDirectory, packageName)
  if (directory === null || !resolvesToCore(coreDirectory, directory)) {
    return null
  }

  const packageJSON = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as { version?: string }

  return { directory, version: packageJSON.version }
}

/**
 * Returns the directory where we install command packages on first use. We
 * give each copy of core its own directory, so a command we install for one
 * copy never runs against another.
 */
export const getInstallDirectory = (coreDirectory: string, version: string) => {
  const hash = createHash('sha256').update(realpathSync(coreDirectory)).digest('hex').slice(0, 8)

  return getPathInCache(['command-packages', `${version}-${hash}`])
}

/** Returns the directory inside the install directory that we give to npm as its prefix. */
export const getPrefix = (installDirectory: string) => join(installDirectory, 'packages')

export const getPackageDirectory = (installDirectory: string, packageName: string) =>
  join(getPrefix(installDirectory), 'node_modules', packageName)

/** Returns the file that we write once we have installed a command package and checked it. */
export const getMarkerPath = (installDirectory: string, packageName: string) =>
  join(installDirectory, 'installed', packageName.replace('/', '+'))

/** Tells whether we finished installing a command package and checked it. */
export const isInstalled = (installDirectory: string, packageName: string) =>
  existsSync(getMarkerPath(installDirectory, packageName)) &&
  existsSync(join(getPackageDirectory(installDirectory, packageName), 'package.json'))

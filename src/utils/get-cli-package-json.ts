import { readFile } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import normalizePackageData, { type Package } from 'normalize-package-data'

import { CORE_PACKAGE } from '../lib/modular/contract.js'

let packageJson: Package | undefined

const getPackageJson = async (): Promise<Package> => {
  if (!packageJson) {
    const packageJsonPath = join(dirname(fileURLToPath(import.meta.url)), '../../package.json')
    const packageData = JSON.parse(await readFile(packageJsonPath, 'utf-8')) as Record<string, unknown>
    try {
      normalizePackageData(packageData)
      packageJson = packageData as Package
      return packageJson
    } catch (error) {
      throw new Error('Could not find package.json', { cause: error })
    }
  }
  return packageJson
}

/** Tells whether this is the modular CLI, where we ship each command in its own package. */
export const isModularCLI = (pkg: Package) => pkg.name === CORE_PACKAGE

/**
 * Returns the name that we report to our API and to telemetry. We report the
 * modular CLI as `netlify-cli` too, so we keep seeing one product in analytics.
 */
export const getReportedName = (pkg: Package) => (isModularCLI(pkg) ? 'netlify-cli' : pkg.name)

export default getPackageJson

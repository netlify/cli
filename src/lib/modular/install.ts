// We install a command package here the first time someone runs its command.
import { existsSync, realpathSync } from 'fs'
import { mkdir, readdir, rm, stat, symlink, utimes, writeFile } from 'fs/promises'
import { dirname, join } from 'path'

import execa from '../../utils/execa.js'

import { CORE_PACKAGE, type Manifest } from './contract.js'
import { getMarkerPath, getPrefix, isInstalled } from './locate.js'
import { withLock } from './lock.js'
import { IntegrityError, verifyInstalledPackages } from './verify.js'

const UNUSED_VERSION_MAX_AGE = 30 * 24 * 60 * 60 * 1000

type InstallOptions = {
  coreDirectory: string
  installDirectory: string
  manifest: Manifest
  packageName: string
  version: string
  onWait?: () => void
  /** Runs `npm install` for one package. Tests replace it. */
  npmInstall?: (prefix: string, spec: string) => Promise<void>
}

/**
 * Links core into the install directory, one level above the npm prefix. We put
 * it there so a command can import core by name, while we keep it out of the
 * directory that npm manages.
 */
const linkCore = async (installDirectory: string, coreDirectory: string) => {
  const link = join(installDirectory, 'node_modules', CORE_PACKAGE)
  const target = realpathSync(coreDirectory)

  if (existsSync(link) && realpathSync(link) === target) {
    return
  }

  await rm(link, { force: true, recursive: true })
  await mkdir(dirname(link), { recursive: true })
  await symlink(target, link, 'junction')
}

/**
 * Runs `npm install` for one package inside the prefix. We must not pass
 * `--prefix`. With it we would lose the machine-wide npmrc, where a registry
 * mirror or a proxy may be set.
 */
const runNpmInstall = async (prefix: string, spec: string) => {
  // We write a `package.json` first, so that the install lands in the prefix
  // and not in a directory above it.
  const packageJSONPath = join(prefix, 'package.json')
  if (!existsSync(packageJSONPath)) {
    await writeFile(packageJSONPath, `${JSON.stringify({ name: 'netlify-cli-command-packages', private: true })}\n`)
  }

  // We turn install scripts off. That way we run nothing that we downloaded
  // before we have checked it, and we give no script the user's tokens.
  await execa(
    'npm',
    [
      'install',
      '--global=false',
      '--ignore-scripts',
      '--save-exact',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      spec,
    ],
    { cwd: prefix, stdio: 'pipe' },
  )
}

/**
 * Records that we loaded a command from an install directory just now. We
 * only remove the install directories that nobody has used for a while.
 */
export const markUsed = async (installDirectory: string) => {
  const now = new Date()

  // We only use this time to save disk space, so we carry on when this fails.
  await utimes(installDirectory, now, now).catch(() => undefined)
}

/** Removes the install directories of other CLI versions that nobody has used for a while. */
const pruneOtherVersions = async (installDirectory: string, version: string) => {
  const parent = dirname(installDirectory)

  for (const entry of await readdir(parent)) {
    if (entry.startsWith(`${version}-`)) {
      continue
    }
    const path = join(parent, entry)
    const { mtimeMs } = await stat(path)
    if (Date.now() - mtimeMs > UNUSED_VERSION_MAX_AGE) {
      await rm(path, { force: true, recursive: true })
    }
  }
}

/**
 * Installs a command package, and the command packages it needs, into the
 * install directory. We let only one process install at a time.
 */
export const installCommandPackage = async ({
  coreDirectory,
  installDirectory,
  manifest,
  packageName,
  version,
  onWait,
  npmInstall = runNpmInstall,
}: InstallOptions) => {
  if (!Object.hasOwn(manifest, packageName)) {
    throw new Error(`${packageName} is not a command package of this version of the CLI.`)
  }

  const prefix = getPrefix(installDirectory)
  await mkdir(installDirectory, { recursive: true })

  await withLock(
    join(installDirectory, 'install.lock'),
    async () => {
      // We check again, because the package may have arrived while we waited.
      if (isInstalled(installDirectory, packageName)) {
        return
      }

      // We create the prefix while we hold the lock, because the process
      // before us removes it when its install fails the check.
      await mkdir(prefix, { recursive: true })
      await linkCore(installDirectory, coreDirectory)
      await npmInstall(prefix, `${packageName}@${version}`)

      let verified: string[]
      try {
        verified = await verifyInstalledPackages(prefix, manifest, version)
        if (!verified.includes(packageName)) {
          throw new IntegrityError(`npm did not install ${packageName}.`)
        }
      } catch (error) {
        // We leave nothing behind that a later run could load without a check.
        await rm(prefix, { force: true, recursive: true })
        await rm(join(installDirectory, 'installed'), { force: true, recursive: true })
        throw error
      }

      for (const name of verified) {
        const marker = getMarkerPath(installDirectory, name)
        await mkdir(dirname(marker), { recursive: true })
        await writeFile(marker, '')
      }
    },
    { onWait },
  )

  // Pruning only saves disk space, so we carry on when it fails.
  await pruneOtherVersions(installDirectory, version).catch(() => undefined)
}

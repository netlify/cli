// We load a command from its own package here. Nothing in `src/` imports this
// file. We add the calls to `loadCommandModule` when we build the modular
// packages in `modular/`, so `netlify-cli` never runs this code.
import { readFile } from 'fs/promises'
import { join } from 'path'
import process from 'process'
import { fileURLToPath, pathToFileURL } from 'url'

import { chalk, logAndThrowError, version } from '../../utils/command-helpers.js'

import { CORE_PACKAGE, MANIFEST_FILE, getCommandName, type Manifest } from './contract.js'
import { installCommandPackage, markUsed } from './install.js'
import { findSiblingCommand, getInstallDirectory, getPackageDirectory, isInstalled } from './locate.js'
import { IntegrityError } from './verify.js'

const AUTO_INSTALL_VARIABLE = 'NETLIFY_CLI_AUTO_INSTALL'

const coreDirectory = fileURLToPath(new URL('../../../', import.meta.url))

const isAutoInstallEnabled = () => ['1', 'true'].includes(process.env[AUTO_INSTALL_VARIABLE] ?? '')

const readManifest = async () => JSON.parse(await readFile(join(coreDirectory, MANIFEST_FILE), 'utf8')) as Manifest

const describeInstallFailure = (error: unknown) => {
  if (error instanceof IntegrityError) {
    return `${error.message} We removed it and did not run it.`
  }
  const isSpawnFailure = error instanceof Error && 'syscall' in error && String(error.syscall).startsWith('spawn')
  if (isSpawnFailure && 'code' in error && error.code === 'ENOENT') {
    return 'We could not find npm. It must be on your PATH.'
  }
  if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' && error.stderr !== '') {
    return error.stderr.trim().split('\n').slice(-15).join('\n')
  }

  return error instanceof Error ? error.message : String(error)
}

/**
 * Loads a module from a command package. We use the package installed next to
 * core when it has our version, or else one that we installed before. We only
 * install a missing package when `NETLIFY_CLI_AUTO_INSTALL` is set to `1`.
 */
export const loadCommandModule = async (packageName: string, modulePath: string): Promise<unknown> => {
  const sibling = await findSiblingCommand(coreDirectory, packageName)
  if (sibling?.version === version) {
    return import(pathToFileURL(join(sibling.directory, modulePath)).href)
  }

  const installDirectory = getInstallDirectory(coreDirectory, version)
  const moduleURL = pathToFileURL(join(getPackageDirectory(installDirectory, packageName), modulePath)).href
  if (isInstalled(installDirectory, packageName)) {
    await markUsed(installDirectory)

    return import(moduleURL)
  }

  const commandName = getCommandName(packageName)
  const packageSpec = `${packageName}@${version}`
  const howToInstall = `Install ${chalk.cyan(packageSpec)} the same way you installed ${CORE_PACKAGE}. For a global install, run ${chalk.cyan(`npm install --global ${packageSpec}`)}.`
  const mismatch = sibling ? ` We found version ${sibling.version ?? 'unknown'}, but this CLI is ${version}.` : ''

  if (!isAutoInstallEnabled()) {
    return logAndThrowError(
      `The ${commandName} command is not installed.${mismatch} ${howToInstall} To have us install a missing command when you run it, set ${AUTO_INSTALL_VARIABLE}=1.`,
    )
  }

  const manifest = await readManifest()

  process.stderr.write(`Installing the ${chalk.cyan(commandName)} command. This happens once per CLI version.\n`)

  try {
    await installCommandPackage({
      coreDirectory,
      installDirectory,
      manifest,
      packageName,
      version,
      onWait: () => {
        process.stderr.write('Waiting for another Netlify CLI process to finish installing.\n')
      },
    })
  } catch (error) {
    return logAndThrowError(
      `Could not install the ${commandName} command. You can add it yourself. ${howToInstall}\n\n${describeInstallFailure(error)}`,
    )
  }

  return import(moduleURL)
}

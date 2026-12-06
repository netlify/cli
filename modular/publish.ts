// We publish the tarballs that `modular/build.ts` made. The command
// packages go first and core goes last, so a published core never points at a
// command that is not on the registry yet. We can run this again after a
// failure, because we skip every package that is already published.
//
// Options: `--registry <url>`, `--tag <tag>`, `--provenance`, `--dry-run`.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

import { CORE_PACKAGE } from '../src/lib/modular/contract.js'

import config, { type BuildManifest } from './config.js'

const run = promisify(execFile)

const outDir = fileURLToPath(new URL(`../${config.outDir}/`, import.meta.url))
const tarballDir = path.join(outDir, 'tarballs')
const { values: options } = parseArgs({
  options: {
    registry: { type: 'string' },
    tag: { type: 'string', default: 'latest' },
    provenance: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
})

// A scoped registry in the user's npm settings would win over `--registry`, so
// we set both.
const scope = CORE_PACKAGE.split('/')[0]
const registryFlags = options.registry
  ? [`--registry=${options.registry}`, `--${scope}:registry=${options.registry}`]
  : []

// On Windows npm is a `.cmd` file, so we need a shell to run it. We don't quote
// the arguments for that shell, so we run npm next to the tarballs and name
// them without a path.
const npm = (args: string[]) =>
  run('npm', [...args, ...registryFlags], { cwd: tarballDir, shell: process.platform === 'win32' })

/** Returns what a failed command printed. */
const getOutput = (error: unknown) => {
  const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown }

  return [stdout, stderr].filter((part) => typeof part === 'string').join('')
}

/** Returns the integrity of a published version, or null when it is not published. */
const getPublishedIntegrity = async (name: string, version: string) => {
  try {
    const { stdout } = await npm(['view', `${name}@${version}`, 'dist.integrity', '--json'])

    return stdout.trim() === '' ? null : (JSON.parse(stdout) as string)
  } catch (error) {
    if (getOutput(error).includes('E404')) {
      return null
    }
    throw error
  }
}

const manifest = JSON.parse(await readFile(path.join(outDir, 'manifest.json'), 'utf8')) as BuildManifest
const names = Object.keys(manifest.packages)
const ordered = [...names.filter((name) => name !== CORE_PACKAGE).sort(), CORE_PACKAGE]

for (const name of ordered) {
  const { integrity, tarball } = manifest.packages[name]
  const published = await getPublishedIntegrity(name, manifest.version)

  if (published === integrity) {
    console.log(`= ${name}@${manifest.version} is already published`)
    continue
  }
  if (published !== null) {
    throw new Error(
      `${name}@${manifest.version} is already published with different contents. Core pins the contents of every command, so we can't mix the two builds. Release a new version instead.`,
    )
  }

  const args = ['publish', `./${tarball}`, '--access=public', `--tag=${options.tag}`]
  if (options.provenance) {
    args.push('--provenance')
  }
  if (options['dry-run']) {
    args.push('--dry-run')
  }

  await npm(args)
  console.log(`+ ${name}@${manifest.version}`)
}

// We cut the compiled CLI in `dist/` into the modular packages. These are
// `@netlify/cli-core` and one `@netlify/cli-<name>` package per command.
// Run `npm run build` first. Pass `--explain` to see why each shared file stayed
// out of core.
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import type { Manifest } from '../src/lib/modular/contract.js'

import config, { type BuildManifest } from './config.js'
import { CORE } from './owners.js'
import { createPlan, type PackagePlan } from './plan.js'

interface RootPackage {
  version: string
  license: string
  author: string
  homepage: string
  bugs: unknown
  repository: unknown
  engines: Record<string, string>
  bin: Record<string, string>
  dependencies: Record<string, string>
}

const run = promisify(execFile)

const rootDir = fileURLToPath(new URL('../', import.meta.url))
const outDir = path.join(rootDir, config.outDir)
const tarballDir = path.join(outDir, 'tarballs')
const rootPackage = JSON.parse(await readFile(path.join(rootDir, 'package.json'), 'utf8')) as RootPackage

/** Lists the `.js` files in a directory as paths relative to the repository root. */
const listModules = async (directory: string) => {
  const entries = await readdir(path.join(rootDir, directory), { recursive: true, withFileTypes: true })

  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => path.relative(rootDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
}

/** Packs a package directory and returns the tarball's file name and integrity. */
const pack = async (packageDir: string) => {
  // On Windows npm is a `.cmd` file, so we need a shell to run it.
  const { stdout } = await run('npm', ['pack', '--json', '--pack-destination', tarballDir], {
    cwd: packageDir,
    shell: process.platform === 'win32',
  })
  const [{ filename, integrity }] = JSON.parse(stdout) as [{ filename: string; integrity: string }]

  return { tarball: filename, integrity }
}

const getReadme = (name: string, isCore: boolean) =>
  isCore
    ? `# ${name}

This is the core of the modular [Netlify CLI](https://github.com/netlify/cli). It has the \`netlify\` binary, login,
and project linking. We ship every other command in its own \`${config.commandPackagePrefix}<name>\` package, and
we install it the first time you run that command.

Most people should install [\`netlify-cli\`](https://www.npmjs.com/package/netlify-cli) instead. It has every
command built in.
`
    : `# ${name}

This is one command of the modular [Netlify CLI](https://github.com/netlify/cli). It only works together with the
same version of [\`${config.corePackage}\`](https://www.npmjs.com/package/${config.corePackage}). You don't need to
install it yourself, because we do that the first time you run the command.
`

const files = [...(await listModules('dist')), ...config.core.roots.filter((root) => !root.startsWith('dist/'))]
const sources = new Map<string, string>()
for (const file of files) {
  sources.set(file, await readFile(path.join(rootDir, file), 'utf8'))
}

const { packages, owners, keptOut } = createPlan({ sources, config, rootDependencies: rootPackage.dependencies })

const getPackage = (owner: string) => {
  const entry = packages.get(owner)
  if (entry === undefined) {
    throw new Error(`The plan has no "${owner}" package.`)
  }

  return entry
}

const basePackageJSON = {
  version: rootPackage.version,
  license: rootPackage.license,
  author: rootPackage.author,
  homepage: rootPackage.homepage,
  bugs: rootPackage.bugs,
  repository: rootPackage.repository,
  type: 'module',
  engines: rootPackage.engines,
  publishConfig: { access: 'public' },
}

await rm(outDir, { recursive: true, force: true })
await mkdir(tarballDir, { recursive: true })

/** Writes one package to disk and returns its directory. */
const writePackage = async (owner: string, entry: PackagePlan, extraFiles: Record<string, string> = {}) => {
  const isCore = owner === CORE
  const packageDir = path.join(outDir, 'packages', entry.name.split('/')[1])
  const packageFiles = ['dist', ...Object.keys(extraFiles)]

  for (const [file, text] of entry.files) {
    const destination = path.join(packageDir, file)
    await mkdir(path.dirname(destination), { recursive: true })
    await writeFile(destination, text)
  }

  for (const asset of config.assets) {
    if (owners.get(asset.usedBy) === owner) {
      await cp(path.join(rootDir, asset.directory), path.join(packageDir, asset.directory), {
        recursive: true,
        filter: (source) => path.basename(source) !== 'node_modules',
      })
      packageFiles.push(asset.directory)
    }
  }

  const dependencies = { ...entry.dependencies }
  for (const command of entry.commands) {
    dependencies[getPackage(command).name] = rootPackage.version
  }

  const packageJSON = isCore
    ? {
        name: entry.name,
        description: 'The core of the modular Netlify CLI. We install each command the first time you run it.',
        ...basePackageJSON,
        bin: rootPackage.bin,
        files: ['bin', ...packageFiles],
        dependencies,
      }
    : {
        name: entry.name,
        description: `The \`${owner}\` command of the modular Netlify CLI. Use it through ${config.corePackage}.`,
        ...basePackageJSON,
        files: packageFiles,
        dependencies,
        // We make the peer optional. Otherwise npm would add a second copy of
        // core when we install this package on first use.
        peerDependencies: { [config.corePackage]: rootPackage.version },
        peerDependenciesMeta: { [config.corePackage]: { optional: true } },
      }

  for (const [file, text] of Object.entries(extraFiles)) {
    await writeFile(path.join(packageDir, file), text)
  }
  await writeFile(path.join(packageDir, 'package.json'), `${JSON.stringify(packageJSON, null, 2)}\n`)
  await writeFile(path.join(packageDir, 'README.md'), getReadme(entry.name, isCore))
  await cp(path.join(rootDir, 'LICENSE'), path.join(packageDir, 'LICENSE'))

  return packageDir
}

const manifest: BuildManifest = { version: rootPackage.version, packages: {} }
const describe = async (entry: PackagePlan, packageDir: string) => {
  manifest.packages[entry.name] = {
    ...(await pack(packageDir)),
    directory: path.relative(outDir, packageDir).split(path.sep).join('/'),
    files: entry.files.size,
    dependencies: Object.keys(entry.dependencies),
    commandPackages: entry.commands.map((command) => getPackage(command).name),
  }
}

const commandOwners = [...packages.keys()].filter((owner) => owner !== CORE).sort()
for (const owner of commandOwners) {
  const entry = getPackage(owner)
  await describe(entry, await writePackage(owner, entry))
}

// We put the integrity of every command tarball in core, so we can check later
// what we install. That is why we pack the commands first.
const commandIntegrity = Object.fromEntries(
  commandOwners.map((owner) => {
    const { name } = getPackage(owner)

    return [name, { integrity: manifest.packages[name].integrity }]
  }),
)
const commandManifest: Manifest = { version: rootPackage.version, packages: commandIntegrity }
const coreFiles = { [config.commandManifest]: `${JSON.stringify(commandManifest, null, 2)}\n` }
const corePackage = getPackage(CORE)
await describe(corePackage, await writePackage(CORE, corePackage, coreFiles))

await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

console.log(`Wrote ${String(packages.size)} packages to ${config.outDir}/\n`)
for (const [name, entry] of Object.entries(manifest.packages)) {
  const needs = entry.commandPackages.length === 0 ? '' : `, needs ${entry.commandPackages.join(', ')}`
  console.log(
    `  ${name.padEnd(36)} ${String(entry.files).padStart(3)} files, ${String(entry.dependencies.length).padStart(2)} dependencies${needs}`,
  )
}

if (process.argv.includes('--explain')) {
  console.log('\nShared files that stayed out of core, and the dependencies that kept them out.')
  for (const { file, commands, blockers } of keptOut) {
    console.log(
      `  ${file} (${owners.get(file) ?? 'no owner'}; used by ${commands.join(', ')})\n      ${blockers.join(', ')}`,
    )
  }
}

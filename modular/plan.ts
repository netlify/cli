// We plan the modular packages here. For each package we work out its files,
// with the imports that cross a package boundary rewritten, and what it depends
// on. We don't touch the disk in this file or in the files it imports, so the
// unit tests can run it on small made-up trees.
import path from 'node:path'

import { COMMAND_PACKAGE_PREFIX, CORE_PACKAGE } from '../src/lib/modular/contract.js'

import type { PlanConfig } from './config.js'
import { parseModule, type ParsedModule } from './imports.js'
import { CORE, assignOwners, type KeptOutFile } from './owners.js'
import { PlanError } from './plan-error.js'

export interface PackagePlan {
  name: string
  /** Each file of the package, with its rewritten text. */
  files: Map<string, string>
  /** The npm packages the files import, with the version ranges from the root. */
  dependencies: Record<string, string>
  /** The commands whose packages this one needs. */
  commands: string[]
}

export interface Plan {
  /** One entry per package, keyed by owner (`core` or a command name). */
  packages: Map<string, PackagePlan>
  /** The owner of each file. */
  owners: Map<string, string>
  /** The shared files that stayed out of core. */
  keptOut: KeptOutFile[]
}

interface PackageDraft {
  name: string
  files: Map<string, string>
  dependencyNames: Set<string>
  /** The commands whose packages this one needs, each with the imports that need it. */
  commands: Map<string, string[]>
}

interface Edit {
  start: number
  end: number
  text: string
}

const getPackageName = (owner: string) => (owner === CORE ? CORE_PACKAGE : `${COMMAND_PACKAGE_PREFIX}${owner}`)

/**
 * Returns the text of a file with the imports that point into another package
 * rewritten. We also add what the file needs to the draft of its package.
 */
const rewriteImports = ({
  parsed,
  owner,
  owners,
  config,
  draft,
}: {
  parsed: ParsedModule
  owner: string
  owners: Map<string, string>
  config: PlanConfig
  draft: PackageDraft
}) => {
  const { file, imports, text } = parsed
  const edits: Edit[] = []

  for (const item of imports) {
    if (item.dependency !== null) {
      draft.dependencyNames.add(item.dependency)
    }
    if (item.target === null) {
      continue
    }

    const targetOwner = owners.get(item.target)
    if (targetOwner === undefined) {
      throw new PlanError('A packaged file imports a file that no package owns.', [`${file} -> ${item.target}`])
    }
    if (targetOwner === owner) {
      continue
    }

    const targetPackage = getPackageName(targetOwner)

    // Core can't depend on a command package, so there we load the module
    // through our loader. We install the package then if it is missing.
    if (owner === CORE) {
      if (item.call === null) {
        throw new PlanError(`Core statically imports a file from the "${targetOwner}" command.`, [
          `${file} -> ${item.target}`,
        ])
      }
      const relative = path.posix.relative(path.posix.dirname(file), config.loader)
      const loader = relative.startsWith('.') ? relative : `./${relative}`
      const call = `import(${JSON.stringify(loader)}).then((loader) => loader.loadCommandModule(${JSON.stringify(targetPackage)}, ${JSON.stringify(item.target)}))`
      edits.push({ start: item.call.start, end: item.call.end, text: call })
      continue
    }

    if (targetOwner !== CORE) {
      draft.commands.set(targetOwner, [...(draft.commands.get(targetOwner) ?? []), `${file} -> ${item.target}`])
    }
    edits.push({
      start: item.literalStart,
      end: item.literalEnd,
      text: JSON.stringify(`${targetPackage}/${item.target}`),
    })
  }

  // We apply the edits from the end of the file so earlier positions stay valid.
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((output, edit) => output.slice(0, edit.start) + edit.text + output.slice(edit.end), text)
}

/**
 * Splits the compiled CLI into packages.
 *
 * `sources` maps each file, as a path from the repository root, to its text.
 * `rootDependencies` is the `dependencies` field of the root `package.json`.
 */
export const createPlan = ({
  sources,
  config,
  rootDependencies,
}: {
  sources: Map<string, string>
  config: PlanConfig
  rootDependencies: Record<string, string>
}): Plan => {
  const modules = new Map([...sources].map(([file, text]) => [file, parseModule(file, text)]))
  const { owners, keptOut } = assignOwners({ modules, config })

  const drafts = new Map<string, PackageDraft>()
  for (const [file, parsed] of [...modules].sort(([a], [b]) => a.localeCompare(b))) {
    const owner = owners.get(file)
    // We don't ship a file that has no owner.
    if (owner === undefined) {
      continue
    }
    const draft = drafts.get(owner) ?? {
      name: getPackageName(owner),
      files: new Map<string, string>(),
      dependencyNames: new Set<string>(),
      commands: new Map<string, string[]>(),
    }
    draft.files.set(file, rewriteImports({ parsed, owner, owners, config, draft }))
    drafts.set(owner, draft)
  }

  for (const [owner, names] of Object.entries(config.extraDependencies)) {
    const draft = drafts.get(owner)
    if (draft === undefined) {
      throw new PlanError(`\`extraDependencies\` names "${owner}", which is not a package.`)
    }
    names.forEach((name) => draft.dependencyNames.add(name))
  }

  // We only accept a dependency between two commands when the config lists it.
  // One import is enough to make a small command install a large one.
  const unlistedCommandDependencies = [...drafts].flatMap(([owner, draft]) => {
    const allowed = config.allowedCommandDependencies[owner] ?? []

    return [...draft.commands].flatMap(([command, imports]) =>
      allowed.includes(command) ? [] : imports.map((entry) => `${owner} needs ${command}: ${entry}`),
    )
  })
  if (unlistedCommandDependencies.length !== 0) {
    throw new PlanError(
      "These imports make one command need another command's package. Change the import, or add the pair to `allowedCommandDependencies`.",
      unlistedCommandDependencies,
    )
  }

  const unusedCommandDependencies = Object.entries(config.allowedCommandDependencies).flatMap(
    ([owner, commands = []]) =>
      commands
        .filter((command) => !drafts.get(owner)?.commands.has(command))
        .map((command) => `${owner} -> ${command}`),
  )
  if (unusedCommandDependencies.length !== 0) {
    throw new PlanError(
      'No import needs these entries of `allowedCommandDependencies`. Remove them from the list.',
      unusedCommandDependencies,
    )
  }

  const unknownDependencies: string[] = []
  const packages = new Map<string, PackagePlan>()
  for (const [owner, draft] of drafts) {
    const dependencies: Record<string, string> = {}
    for (const name of [...draft.dependencyNames].sort()) {
      if (name in rootDependencies) {
        dependencies[name] = rootDependencies[name]
      } else {
        unknownDependencies.push(`${name} (imported by the "${owner}" package)`)
      }
    }
    packages.set(owner, {
      name: draft.name,
      files: draft.files,
      dependencies,
      commands: [...draft.commands.keys()].sort(),
    })
  }
  if (unknownDependencies.length !== 0) {
    throw new PlanError('These modules are imported but are not in the root `dependencies`.', unknownDependencies)
  }

  // A root dependency that nothing imports would be missing from every package.
  const usedDependencies = new Set([...packages.values()].flatMap((entry) => Object.keys(entry.dependencies)))
  const unusedDependencies = Object.keys(rootDependencies).filter((name) => !usedDependencies.has(name))
  if (unusedDependencies.length !== 0) {
    throw new PlanError(
      'No package imports these root dependencies. Remove them, or name the package that needs them in `extraDependencies`.',
      unusedDependencies,
    )
  }

  return { packages, owners, keptOut }
}

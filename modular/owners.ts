// We decide here which package each compiled file of the CLI ships in. We call
// that package the owner of the file.
import type { PlanConfig } from './config.js'
import type { ParsedModule } from './imports.js'
import { PlanError } from './plan-error.js'

/** The owner of every file that ships in the core package. Any other owner is a command name. */
export const CORE = 'core'

export interface KeptOutFile {
  file: string
  commands: string[]
  /** The dependencies that core may not have. */
  blockers: string[]
}

/** Returns the command whose folder a file lives in, or null. */
const getCommandFolder = (file: string) => /^dist\/commands\/([^/]+)\//.exec(file)?.[1] ?? null

/**
 * Decides which package each compiled file ships in, and returns that as the
 * owner of the file. An owner is `core` or the name of a command. We ship a
 * file in one package only, so every other package that needs it imports it
 * from its owner's package.
 *
 * Also returns the shared files that stayed out of core, with the dependencies
 * that kept them out.
 *
 * `modules` maps each file, as a path from the repository root, to its imports.
 */
export const assignOwners = ({ modules, config }: { modules: Map<string, ParsedModule>; config: PlanConfig }) => {
  const files = [...modules.keys()]
  const allowedCoreDependencies = new Set(config.core.allowedDependencies)

  const getModule = (file: string) => {
    const parsed = modules.get(file)
    if (parsed === undefined) {
      throw new PlanError(`We have no source for ${file}.`)
    }

    return parsed
  }

  const reservedFiles = files.filter((file) => getCommandFolder(file) === CORE)
  if (reservedFiles.length !== 0) {
    throw new PlanError(`A command can't be named "${CORE}", because its package would clash with core.`, reservedFiles)
  }

  const missingRoots = [...config.core.roots, config.loader].filter((root) => !modules.has(root))
  if (missingRoots.length !== 0) {
    throw new PlanError('These core files do not exist. Did you run `npm run build`?', missingRoots)
  }

  // We treat a file loaded by path like a static import, so it always lands in
  // the same package as the file that loads it.
  const pathLoadedTargets = new Map<string, string[]>()
  for (const [loader, targets] of Object.entries(config.pathLoaded)) {
    const resolved = targets.flatMap((target) =>
      target.endsWith('/') ? files.filter((file) => file.startsWith(target)) : [target],
    )
    pathLoadedTargets.set(loader, resolved)
  }

  const getImportTargets = (file: string, isDynamic: boolean) =>
    getModule(file).imports.flatMap((entry) =>
      entry.target !== null && entry.isDynamic === isDynamic ? [entry.target] : [],
    )

  const getStaticTargets = (file: string) => [...getImportTargets(file, false), ...(pathLoadedTargets.get(file) ?? [])]

  const getDynamicTargets = (file: string) => getImportTargets(file, true)

  const getDependencies = (file: string) =>
    getModule(file).imports.flatMap((entry) => (entry.dependency === null ? [] : [entry.dependency]))

  const brokenImports = files.flatMap((file) =>
    [...getStaticTargets(file), ...getDynamicTargets(file)]
      .filter((target) => !modules.has(target))
      .map((target) => `${file} -> ${target}`),
  )
  if (brokenImports.length !== 0) {
    throw new PlanError('These imports point at files that do not exist.', brokenImports)
  }

  // Core is everything the roots need to start the CLI. We follow dynamic
  // imports too, except inside a command's folder. There, a dynamic import is
  // where the command loads its code, and that is where we cut.
  const core = new Set<string>()
  const addToCore = (file: string) => {
    if (core.has(file)) {
      return
    }
    core.add(file)
    getStaticTargets(file).forEach(addToCore)
    if (getCommandFolder(file) === null) {
      getDynamicTargets(file).forEach(addToCore)
    }
  }
  ;[...config.core.roots, config.loader].forEach(addToCore)

  // For every file outside core, we record which commands can reach it.
  const usedBy = new Map<string, Set<string>>()
  const markUsed = (file: string, command: string) => {
    if (core.has(file)) {
      return
    }
    const commands = usedBy.get(file) ?? new Set<string>()
    if (commands.has(command)) {
      return
    }
    commands.add(command)
    usedBy.set(file, commands)
    for (const target of [...getStaticTargets(file), ...getDynamicTargets(file)]) {
      markUsed(target, command)
    }
  }
  for (const file of core) {
    const command = getCommandFolder(file)
    if (command !== null) {
      for (const target of getDynamicTargets(file)) {
        markUsed(target, command)
      }
    }
  }

  const getStaticClosure = (file: string, closure = new Set<string>()) => {
    if (core.has(file) || closure.has(file)) {
      return closure
    }
    closure.add(file)
    for (const target of getStaticTargets(file)) {
      getStaticClosure(target, closure)
    }

    return closure
  }

  // We move a file that several commands use into core, as long as it brings no
  // dependency that core may not have.
  const promoted = new Set<string>()
  const keptOut: KeptOutFile[] = []
  const loadedByPath = new Set([...pathLoadedTargets.values()].flat())
  for (const [file, commands] of usedBy) {
    // We only move a file loaded by path together with the file that loads it.
    if (commands.size < 2 || loadedByPath.has(file)) {
      continue
    }
    const closure = [...getStaticClosure(file)]
    const blockers = new Set(
      closure.flatMap((member) => getDependencies(member).filter((name) => !allowedCoreDependencies.has(name))),
    )
    if (blockers.size === 0) {
      closure.forEach((member) => promoted.add(member))
    } else {
      keptOut.push({ file, commands: [...commands].sort(), blockers: [...blockers].sort() })
    }
  }
  for (const file of promoted) {
    core.add(file)
    usedBy.delete(file)
  }

  // A command may depend on the commands in its entry of
  // `allowedCommandDependencies`, and on the ones those may depend on.
  const reachable = new Map<string, Set<string>>()
  const getReachable = (command: string) => {
    const known = reachable.get(command)
    if (known !== undefined) {
      return known
    }
    const reached = new Set<string>()
    reachable.set(command, reached)
    for (const next of config.allowedCommandDependencies[command] ?? []) {
      reached.add(next)
      getReachable(next).forEach((name) => reached.add(name))
    }

    return reached
  }

  const owners = new Map<string, string>()
  for (const file of core) {
    owners.set(file, CORE)
  }

  // We ship a file that one command uses in that command's package. We ship a
  // file that several commands use with the one command that all the others
  // may depend on.
  const unplaced: string[] = []
  for (const [file, commands] of usedBy) {
    const candidates = [...commands].filter((candidate) =>
      [...commands].every((command) => command === candidate || getReachable(command).has(candidate)),
    )
    if (candidates.length === 1) {
      owners.set(file, candidates[0])
    } else {
      unplaced.push(`${file} (used by ${[...commands].sort().join(', ')})`)
    }
  }
  if (unplaced.length !== 0) {
    throw new PlanError(
      "Several commands use these files, and we can't tell which package they ship in. One of the commands must be a command that all the others may depend on. Add a pair to `allowedCommandDependencies`.",
      unplaced,
    )
  }

  // We give a file loaded by path the same owner as the file that loads it.
  for (const [loader, targets] of pathLoadedTargets) {
    const loaderOwner = owners.get(loader)
    for (const target of targets) {
      if (loaderOwner !== undefined && owners.get(target) !== CORE) {
        owners.set(target, loaderOwner)
      }
    }
  }

  const unowned = files.filter((file) => !owners.has(file) && !getModule(file).isEmpty && !config.ignore.includes(file))
  if (unowned.length !== 0) {
    throw new PlanError('No package owns these files. Add them to `pathLoaded` or `ignore` in the config.', unowned)
  }

  const splitPathLoads = [...pathLoadedTargets].flatMap(([loader, targets]) =>
    targets
      .filter((target) => owners.get(target) !== owners.get(loader))
      .map(
        (target) =>
          `${loader} (${owners.get(loader) ?? 'no owner'}) loads ${target} (${owners.get(target) ?? 'no owner'})`,
      ),
  )
  if (splitPathLoads.length !== 0) {
    throw new PlanError(
      'These files load another file by path, but the two landed in different packages.',
      splitPathLoads,
    )
  }

  const forbiddenCoreImports = [...core].flatMap((file) =>
    getDependencies(file)
      .filter((name) => !allowedCoreDependencies.has(name))
      .map((name) => `${file} imports ${name}`),
  )
  if (forbiddenCoreImports.length !== 0) {
    throw new PlanError(
      'Core imports dependencies that are not in `core.allowedDependencies`.',
      [...new Set(forbiddenCoreImports)].sort(),
    )
  }

  // We refuse an entry that no core file uses. If we kept it, we would not
  // notice a later import of that package into core.
  const coreDependencies = new Set([...core].flatMap(getDependencies))
  const unusedAllowedDependencies = config.core.allowedDependencies.filter((name) => !coreDependencies.has(name))
  if (unusedAllowedDependencies.length !== 0) {
    throw new PlanError(
      'No core file imports these entries of `core.allowedDependencies`. Remove them from the list.',
      unusedAllowedDependencies,
    )
  }

  return { owners, keptOut }
}

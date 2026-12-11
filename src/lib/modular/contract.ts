// We use these names and this manifest shape twice. Once when we build the
// packages in `modular/`, and once when the CLI runs. We keep one copy here.

export const CORE_PACKAGE = '@netlify/cli-core'
export const COMMAND_PACKAGE_PREFIX = '@netlify/cli-'

/** The file in core that lists the command packages of its release. */
export const MANIFEST_FILE = 'command-packages.json'

/**
 * The integrity of every command package of a release, by package name. We
 * write it to `MANIFEST_FILE` when we build core, and read it when the CLI runs.
 */
export type Manifest = Partial<Record<string, string>>

/** Returns the command that a command package holds, like `blobs` for `@netlify/cli-blobs`. */
export const getCommandName = (packageName: string) => packageName.slice(COMMAND_PACKAGE_PREFIX.length)

// We use these names and this manifest shape twice. Once when we build the
// packages in `modular/`, and once when the CLI runs. We keep one copy here.

export const CORE_PACKAGE = '@netlify/cli-core'
export const COMMAND_PACKAGE_PREFIX = '@netlify/cli-'

/** The file in core that lists the command packages of its release. */
export const MANIFEST_FILE = 'command-packages.json'

/** What we write to `MANIFEST_FILE` when we build core, and read when the CLI runs. */
export type Manifest = {
  version: string
  packages: Partial<Record<string, { integrity: string }>>
}

/** Returns the command that a command package holds, like `blobs` for `@netlify/cli-blobs`. */
export const getCommandName = (packageName: string) =>
  packageName.startsWith(COMMAND_PACKAGE_PREFIX) ? packageName.slice(COMMAND_PACKAGE_PREFIX.length) : packageName

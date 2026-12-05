// Settings for `modular/build.ts`, which cuts the compiled CLI into the modular
// packages. All paths are relative to the repository root.
import { COMMAND_PACKAGE_PREFIX, CORE_PACKAGE, MANIFEST_FILE } from '../src/lib/modular/contract.js'

/** The settings that `createPlan` reads. We explain each one where we set it below. */
export interface PlanConfig {
  corePackage: string
  commandPackagePrefix: string
  loader: string
  core: { roots: string[]; allowedDependencies: string[] }
  pathLoaded: Record<string, string[]>
  extraDependencies: Record<string, string[]>
  allowedCommandDependencies: Partial<Record<string, string[]>>
  ignore: string[]
}

export interface Config extends PlanConfig {
  outDir: string
  commandManifest: string
  assets: { directory: string; usedBy: string }[]
}

/** What `build.ts` writes to `manifest.json` for `publish.ts` to read. */
export interface BuildManifest {
  version: string
  packages: Record<
    string,
    {
      tarball: string
      integrity: string
      directory: string
      files: number
      dependencies: string[]
      commandPackages: string[]
    }
  >
}

const config: Config = {
  outDir: 'dist-modular',
  corePackage: CORE_PACKAGE,
  commandPackagePrefix: COMMAND_PACKAGE_PREFIX,

  // The core file that we use to load a module from a command package. In core
  // we call its `loadCommandModule` function where the source had `import()`.
  loader: 'dist/lib/modular/load.js',

  // The file in the core package that lists the integrity of every command
  // package. We read it under this name when the CLI runs.
  commandManifest: MANIFEST_FILE,

  core: {
    // We start from these files and keep everything they need to start the CLI.
    roots: ['bin/run.js'],

    // The only dependencies that core may have. We fail the build when a core
    // file imports anything else, so core stays small. We also fail it when no
    // core file imports one of these.
    allowedDependencies: [
      '@inquirer/prompts',
      '@netlify/api',
      '@netlify/build-info',
      '@netlify/config',
      '@netlify/dev-utils',
      '@netlify/edge-functions-bootstrap',
      'boxen',
      'chalk',
      'ci-info',
      'clean-deep',
      'commander',
      'debug',
      'dotenv',
      'env-paths',
      'envinfo',
      'execa',
      'fastest-levenshtein',
      'find-up',
      'fuzzy',
      'get-port',
      'git-repo-info',
      'gitconfiglocal',
      'https-proxy-agent',
      'is-docker',
      'is-wsl',
      'isexe',
      'jsonc-parser',
      'nanospinner',
      'node-fetch',
      'normalize-package-data',
      'open',
      'p-map',
      'p-wait-for',
      'parse-github-url',
      'prettyjson',
      'terminal-link',
      'toml',
      'update-notifier',
      'write-file-atomic',
      'ws',
      'yauzl',
    ],
  },

  // Files that we load by path at runtime, so no import statement points at them.
  // Each one must ship in the same package as the file that loads it. An entry
  // that ends with a slash covers every file in that directory.
  pathLoaded: {
    'dist/utils/telemetry/telemetry.js': ['dist/utils/telemetry/request.js'],
    'dist/utils/telemetry/report-error.js': ['dist/utils/telemetry/request.js'],
    'dist/utils/init/agent-skills-refresh.js': ['dist/utils/init/agent-skills-refresh-worker.js'],
    'dist/lib/functions/runtimes/js/index.js': ['dist/lib/functions/runtimes/js/worker.js'],
    'dist/commands/completion/completion.js': ['dist/lib/completion/script.js'],
    'dist/commands/recipes/common.js': ['dist/recipes/'],
  },

  // Directories outside `dist` that a compiled file reads at runtime. We copy
  // each one into the package that owns the file in `usedBy`.
  assets: [{ directory: 'functions-templates', usedBy: 'dist/commands/functions/functions-create.js' }],

  // The only dependencies we accept between command packages. Installing the
  // command on the left also installs the ones on the right. We fail the build
  // on a pair that is not here, and on a pair here that no import needs.
  //
  // We also use this list to place a file that several commands use, when core
  // can't have it. We ship it with the command that the others may depend on.
  allowedCommandDependencies: {
    deploy: ['build'],
    dev: ['functions', 'recipes'],
    serve: ['dev', 'functions'],
  },

  // Dependencies that a package needs but that no import statement shows.
  extraDependencies: {
    // Users import this by name in the edge functions they write.
    dev: ['@netlify/edge-functions', '@opentelemetry/api'],
    // We pin this in the root so that every tracing library shares one copy.
    build: ['@opentelemetry/api'],
  },

  // Compiled files that the modular packages don't need.
  ignore: [
    // The entry point of the `netlify` package.
    'dist/index.js',
    // We only use this in the `netlify-cli` postinstall script.
    'dist/commands/index.js',
    // No source file imports these two.
    'dist/utils/parse-raw-flags.js',
    'dist/commands/logs/build.js',
  ],
}

export default config

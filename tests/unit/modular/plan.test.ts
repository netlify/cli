import { describe, expect, test } from 'vitest'

import { createPlan } from '../../../modular/plan.js'

const config = {
  corePackage: '@netlify/cli-core',
  commandPackagePrefix: '@netlify/cli-',
  loader: 'dist/lib/modular/load.js',
  core: { roots: ['bin/run.js'], allowedDependencies: ['commander', 'chalk'] },
  pathLoaded: {},
  extraDependencies: {},
  allowedCommandDependencies: {},
  ignore: [],
}

const rootDependencies = { commander: '^12.0.0', chalk: '^6.0.0', express: '^5.0.0', '@netlify/blobs': '^11.0.0' }

// A small CLI with two commands. Each registration file loads its handler with a
// dynamic import, like the real ones do.
const baseSources = {
  'bin/run.js': `const { main } = await import('../dist/commands/main.js')`,
  'dist/lib/modular/load.js': `export const loadCommandModule = () => {}`,
  'dist/commands/main.js': `
    import { Command } from 'commander'
    import '../utils/log.js'
    import './blobs/index.js'
    import './dev/index.js'
  `,
  'dist/commands/blobs/index.js': `export const run = async () => { await import('./blobs-get.js') }`,
  'dist/commands/blobs/blobs-get.js': `
    import { getStore } from '@netlify/blobs'
    import { log } from '../../utils/log.js'
  `,
  'dist/commands/dev/index.js': `export const run = () => import('./dev.js')`,
  'dist/commands/dev/dev.js': `
    import express from 'express'
    import { log } from '../../utils/log.js'
  `,
  'dist/utils/log.js': `import chalk from 'chalk'\nexport const log = () => {}`,
}

const plan = (sources: Record<string, string> = {}, overrides: object = {}) =>
  createPlan({
    sources: new Map(Object.entries({ ...baseSources, ...sources })),
    config: { ...config, ...overrides },
    rootDependencies,
  })

// Both commands use a file that core may not have, so `blobs` needs the `dev` package.
const sharedServer = {
  'dist/commands/blobs/blobs-get.js': `import { getStore } from '@netlify/blobs'\nimport '../../utils/server.js'`,
  'dist/commands/dev/dev.js': `import '../../utils/server.js'`,
  'dist/utils/server.js': `import express from 'express'`,
}

describe('createPlan', () => {
  test('keeps what the CLI needs to start in core and gives each handler to its command', () => {
    const { owners } = plan()

    expect(Object.fromEntries(owners)).toEqual({
      'bin/run.js': 'core',
      'dist/lib/modular/load.js': 'core',
      'dist/commands/main.js': 'core',
      'dist/commands/blobs/index.js': 'core',
      'dist/commands/dev/index.js': 'core',
      'dist/utils/log.js': 'core',
      'dist/commands/blobs/blobs-get.js': 'blobs',
      'dist/commands/dev/dev.js': 'dev',
    })
  })

  test('gives each package the dependencies its files import', () => {
    const { packages } = plan()

    expect(packages.get('core')).toMatchObject({
      name: '@netlify/cli-core',
      dependencies: { chalk: '^6.0.0', commander: '^12.0.0' },
      commands: [],
    })
    expect(packages.get('blobs')).toMatchObject({
      name: '@netlify/cli-blobs',
      dependencies: { '@netlify/blobs': '^11.0.0' },
      commands: [],
    })
  })

  test('makes core load a command through the loader', () => {
    const { packages } = plan()

    expect(packages.get('core')?.files.get('dist/commands/blobs/index.js')).toBe(
      `export const run = async () => { await import("../../lib/modular/load.js").then((loader) => loader.loadCommandModule("@netlify/cli-blobs", "dist/commands/blobs/blobs-get.js")) }`,
    )
  })

  test('makes a command import core by package name', () => {
    const { packages } = plan()
    const text = packages.get('blobs')?.files.get('dist/commands/blobs/blobs-get.js')

    expect(text).toContain(`import { log } from "@netlify/cli-core/dist/utils/log.js"`)
    expect(text).toContain(`import { getStore } from '@netlify/blobs'`)
  })

  test('moves a file that two commands share into core when core may have its dependencies', () => {
    const { owners } = plan({
      'dist/commands/blobs/blobs-get.js': `import { getStore } from '@netlify/blobs'\nimport '../../utils/shared.js'`,
      'dist/commands/dev/dev.js': `import express from 'express'\nimport '../../utils/shared.js'`,
      'dist/utils/shared.js': `import chalk from 'chalk'\nimport './shared-helper.js'`,
      'dist/utils/shared-helper.js': `export {}\nexport const helper = 1`,
    })

    expect(owners.get('dist/utils/shared.js')).toBe('core')
    expect(owners.get('dist/utils/shared-helper.js')).toBe('core')
  })

  test('ships a shared file that core may not have with the command that the others may depend on', () => {
    const { owners, packages, keptOut } = plan(sharedServer, { allowedCommandDependencies: { blobs: ['dev'] } })

    expect(owners.get('dist/utils/server.js')).toBe('dev')
    expect(keptOut).toEqual([{ file: 'dist/utils/server.js', commands: ['blobs', 'dev'], blockers: ['express'] }])
    expect(packages.get('blobs')?.commands).toEqual(['dev'])
    expect(packages.get('blobs')?.files.get('dist/commands/blobs/blobs-get.js')).toContain(
      `import "@netlify/cli-dev/dist/utils/server.js"`,
    )
  })

  test('keeps a file loaded by path with the file that loads it', () => {
    const { owners } = plan(
      {
        'dist/commands/dev/dev.js': `import express from 'express'\nimport './worker-host.js'`,
        'dist/commands/dev/worker-host.js': `export const start = () => {}`,
        'dist/commands/dev/worker.js': `import chalk from 'chalk'`,
      },
      { pathLoaded: { 'dist/commands/dev/worker-host.js': ['dist/commands/dev/worker.js'] } },
    )

    expect(owners.get('dist/commands/dev/worker.js')).toBe('dev')
  })

  test('adds the extra dependencies from the config', () => {
    const { packages } = plan({}, { extraDependencies: { dev: ['@netlify/blobs'] } })

    expect(packages.get('dev')?.dependencies).toEqual({ '@netlify/blobs': '^11.0.0', express: '^5.0.0' })
  })

  test('fails when core imports a dependency it may not have', () => {
    expect(() => plan({ 'dist/utils/log.js': `import express from 'express'` })).toThrow(
      /Core imports dependencies that are not in `core.allowedDependencies`.\n {2}dist\/utils\/log.js imports express/,
    )
  })

  test('fails when the allowlist has a dependency that no core file imports', () => {
    expect(() =>
      plan({}, { core: { roots: ['bin/run.js'], allowedDependencies: ['commander', 'chalk', 'express'] } }),
    ).toThrow(/No core file imports these entries of `core.allowedDependencies`.*\n {2}express/)
  })

  test('fails when commands share a file and the config does not say which one the others may depend on', () => {
    expect(() => plan(sharedServer)).toThrow(
      /can't tell which package they ship in.*\n {2}dist\/utils\/server.js \(used by blobs, dev\)/,
    )
  })

  test('fails when two commands that share a file may depend on each other', () => {
    expect(() => plan(sharedServer, { allowedCommandDependencies: { blobs: ['dev'], dev: ['blobs'] } })).toThrow(
      /can't tell which package they ship in.*\n {2}dist\/utils\/server.js \(used by blobs, dev\)/,
    )
  })

  test('fails when a command imports from a command that it only reaches through another one', () => {
    const sources = {
      'dist/commands/main.js': `
        import { Command } from 'commander'
        import '../utils/log.js'
        import './blobs/index.js'
        import './dev/index.js'
        import './serve/index.js'
      `,
      'dist/commands/blobs/blobs-get.js': `import { getStore } from '@netlify/blobs'\nimport '../../utils/server.js'`,
      'dist/commands/serve/index.js': `export const run = () => import('./serve.js')`,
      'dist/commands/serve/serve.js': `import '../../utils/server.js'`,
      'dist/utils/server.js': `import express from 'express'`,
    }

    expect(() => plan(sources, { allowedCommandDependencies: { blobs: ['dev'], dev: ['serve'] } })).toThrow(
      /add the pair to `allowedCommandDependencies`.\n {2}blobs needs serve: dist\/commands\/blobs\/blobs-get.js -> dist\/utils\/server.js/,
    )
  })

  test('fails when the config lists a pair of commands that no import needs', () => {
    expect(() => plan({}, { allowedCommandDependencies: { blobs: ['dev'] } })).toThrow(
      /No import needs these entries of `allowedCommandDependencies`.*\n {2}blobs -> dev/,
    )
  })

  test('fails when a command is named like the core package', () => {
    expect(() => plan({ 'dist/commands/core/index.js': `export const run = () => {}` })).toThrow(
      /A command can't be named "core".*\n {2}dist\/commands\/core\/index.js/,
    )
  })

  test('fails when no package owns a file', () => {
    expect(() => plan({ 'dist/utils/orphan.js': `export const orphan = 1` })).toThrow(
      /No package owns these files.*\n {2}dist\/utils\/orphan.js/,
    )
  })

  test('accepts unowned files that are ignored or hold only types', () => {
    const { owners } = plan(
      { 'dist/utils/orphan.js': `export const orphan = 1`, 'dist/utils/types.js': `export {};` },
      { ignore: ['dist/utils/orphan.js'] },
    )

    expect(owners.has('dist/utils/orphan.js')).toBe(false)
    expect(owners.has('dist/utils/types.js')).toBe(false)
  })

  test('fails when a file imports a module that is not a root dependency', () => {
    expect(() => plan({ 'dist/commands/dev/dev.js': `import express from 'express'\nimport 'left-pad'` })).toThrow(
      /not in the root `dependencies`.\n {2}left-pad \(imported by the "dev" package\)/,
    )
  })

  test('fails when no package would carry a root dependency', () => {
    expect(() => plan({ 'dist/commands/dev/dev.js': `export {}\nexport const dev = 1` })).toThrow(
      /No package imports these root dependencies.*\n {2}express/,
    )
  })

  test('fails when an import points at a file that does not exist', () => {
    expect(() => plan({ 'dist/utils/log.js': `import './missing.js'` })).toThrow(
      /do not exist.\n {2}dist\/utils\/log.js -> dist\/utils\/missing.js/,
    )
  })
})

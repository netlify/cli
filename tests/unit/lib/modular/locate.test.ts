import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { findNextTo } from '../../../../src/lib/modular/locate.js'

const DEV = '@netlify/cli-dev'

describe('findNextTo', () => {
  let root: string

  const addPackage = async (directory: string) => {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'package.json'), '{}')

    return directory
  }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'netlify-cli-next-to-')))
  })

  afterEach(async () => {
    await rm(root, { force: true, recursive: true })
  })

  test('finds a package in the directory that holds core', async () => {
    const core = await addPackage(join(root, 'project', 'node_modules', '@netlify', 'cli-core'))
    const command = await addPackage(join(root, 'project', 'node_modules', DEV))

    expect(findNextTo(core, DEV)).toBe(command)
  })

  test('finds a package next to a core that a package manager linked into its store', async () => {
    const modules = join(root, 'project', 'node_modules')
    const core = await addPackage(join(modules, '.store', 'core@1.2.3', 'node_modules', '@netlify', 'cli-core'))
    const command = await addPackage(join(modules, DEV))
    await symlink(core, join(modules, '@netlify', 'cli-core'), 'junction')

    expect(findNextTo(join(modules, '@netlify', 'cli-core'), DEV)).toBe(command)
  })

  test('returns the real path of a package that a package manager linked into its store', async () => {
    const modules = join(root, 'project', 'node_modules')
    const core = await addPackage(join(modules, '@netlify', 'cli-core'))
    const command = await addPackage(join(modules, '.store', 'dev@1.2.3', 'node_modules', DEV))
    await symlink(command, join(modules, DEV), 'junction')

    expect(findNextTo(core, DEV)).toBe(command)
  })

  test('ignores a package in a directory above the install', async () => {
    const core = await addPackage(join(root, 'project', 'node_modules', '@netlify', 'cli-core'))
    await addPackage(join(root, 'node_modules', DEV))

    expect(findNextTo(core, DEV)).toBeNull()
  })
})

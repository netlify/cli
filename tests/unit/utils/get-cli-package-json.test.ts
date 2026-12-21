import type { Package } from 'normalize-package-data'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { getReportedName, isModularCLI } from '../../../src/utils/get-cli-package-json.js'

vi.mock('fs/promises', async (importActual: () => Promise<typeof import('fs/promises')>) => {
  const fs = await importActual()

  return {
    ...fs,
    readFile: vi.fn(fs.readFile),
  }
})

describe('getCLIPackageJson', () => {
  let getCLIPackageJson: typeof import('../../../src/utils/get-cli-package-json.js').default
  let readFile: typeof import('fs/promises').readFile

  beforeEach(async () => {
    // Reevaluate modules (and the mock factory) to avoid the singleton cache in getPackageJson leaking between tests
    vi.resetModules()
    ;({ readFile } = await import('fs/promises'))
    ;({ default: getCLIPackageJson } = await import('../../../src/utils/get-cli-package-json.js'))
  })

  test('should return the package.json of netlify-cli', async () => {
    const packageJson = await getCLIPackageJson()

    expect(packageJson).not.toBeUndefined()
    expect(packageJson.name).toBe('netlify-cli')
  })

  test('should not re-read package.json', async () => {
    // first call reads from file-system
    await getCLIPackageJson()
    expect(readFile).toHaveBeenCalledOnce()

    vi.mocked(readFile).mockClear()

    // second call should cache and not read from file-system
    const packageJson = await getCLIPackageJson()

    expect(packageJson).not.toBeUndefined()
    expect(packageJson.name).toBe('netlify-cli')

    expect(readFile).not.toHaveBeenCalled()
  })
})

describe('the modular CLI', () => {
  const fullCLI = { name: 'netlify-cli', version: '1.0.0' } as Package
  const modularCLI = { name: '@netlify/cli-core', version: '1.0.0' } as Package

  test('should report under the name of the full CLI', () => {
    expect(getReportedName(fullCLI)).toBe('netlify-cli')
    expect(getReportedName(modularCLI)).toBe('netlify-cli')
  })

  test('should be told apart from the full CLI', () => {
    expect(isModularCLI(fullCLI)).toBe(false)
    expect(isModularCLI(modularCLI)).toBe(true)
  })
})

import { describe, expect, test } from 'vitest'

import { parseModule } from '../../../modular/imports.js'

describe('parseModule', () => {
  test('finds static, re-exported and dynamic imports', () => {
    const { imports } = parseModule(
      'dist/a/b.js',
      `import x from 'chalk'\nexport { y } from '../c.js'\nconst z = await import('./d.js')\nimport fs from 'node:fs'\nimport os from 'os'`,
    )

    expect(imports.map(({ dependency, target, isDynamic }) => ({ dependency, target, isDynamic }))).toEqual([
      { dependency: 'chalk', target: null, isDynamic: false },
      { dependency: null, target: 'dist/c.js', isDynamic: false },
      { dependency: null, target: 'dist/a/d.js', isDynamic: true },
      { dependency: null, target: null, isDynamic: false },
      { dependency: null, target: null, isDynamic: false },
    ])
  })

  test('finds a dynamic import that has options', () => {
    const { imports } = parseModule('dist/a.js', `await import('./b.js', { with: { type: 'json' } })`)

    expect(imports.map(({ target, isDynamic }) => ({ target, isDynamic }))).toEqual([
      { target: 'dist/b.js', isDynamic: true },
    ])
  })

  test('ignores imports that only appear in comments', () => {
    const { imports } = parseModule('dist/a.js', `/** @param {import('@bugsnag/js').Event} event */\nexport {}`)

    expect(imports).toEqual([])
  })

  test('names the package of a deep import', () => {
    const { imports } = parseModule('dist/a.js', `import '@netlify/blobs/server'\nimport 'lodash/merge.js'`)

    expect(imports.map(({ dependency }) => dependency)).toEqual(['@netlify/blobs', 'lodash'])
  })
})

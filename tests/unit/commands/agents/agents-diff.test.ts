import { describe, expect, test, vi } from 'vitest'

import { colorizeDiff } from '../../../../src/commands/agents/agents-diff.js'

const { tag } = vi.hoisted(() => ({ tag: (name: string) => (text: string) => `<${name}>${text}` }))

vi.mock('../../../../src/utils/command-helpers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/utils/command-helpers.js')>()),
  chalk: { bold: tag('bold'), cyan: tag('cyan'), green: tag('green'), red: tag('red') },
}))

describe('colorizeDiff', () => {
  test('colors headers, hunks, additions and removals', () => {
    const diff = [
      'diff --git a/index.html b/index.html',
      'index 1111111..2222222 100644',
      '--- a/index.html',
      '+++ b/index.html',
      '@@ -1 +1 @@',
      '-<h1>Hello</h1>',
      '+<h1>Hello, world</h1>',
      ' <p>unchanged</p>',
    ].join('\n')

    expect(colorizeDiff(diff).split('\n')).toEqual([
      '<bold>diff --git a/index.html b/index.html',
      '<bold>index 1111111..2222222 100644',
      '<bold>--- a/index.html',
      '<bold>+++ b/index.html',
      '<cyan>@@ -1 +1 @@',
      '<red>-<h1>Hello</h1>',
      '<green>+<h1>Hello, world</h1>',
      ' <p>unchanged</p>',
    ])
  })

  test('distinguishes header-like code from file headers across hunks', () => {
    const diff = [
      '--- a/index.js',
      '+++ b/index.js',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '---counter',
      '\\ No newline at end of file',
      '+++counter',
      'diff --git a/other.js b/other.js',
      '--- a/other.js',
      '+++ b/other.js',
      '@@ -0,0 +1 @@',
      '+++value',
      '',
    ].join('\n')

    expect(colorizeDiff(diff).split('\n')).toEqual([
      '<bold>--- a/index.js',
      '<bold>+++ b/index.js',
      '<cyan>@@ -1,2 +1,2 @@',
      ' keep',
      '<red>---counter',
      '\\ No newline at end of file',
      '<green>+++counter',
      '<bold>diff --git a/other.js b/other.js',
      '<bold>--- a/other.js',
      '<bold>+++ b/other.js',
      '<cyan>@@ -0,0 +1 @@',
      '<green>+++value',
      '',
    ])
  })
})

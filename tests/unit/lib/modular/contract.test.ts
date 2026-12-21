import { describe, expect, test } from 'vitest'

import { getCommandName } from '../../../../src/lib/modular/contract.js'

describe('getCommandName', () => {
  test('keeps the whole name of a command that has a dash in it', () => {
    expect(getCommandName('@netlify/cli-blobs')).toBe('blobs')
    expect(getCommandName('@netlify/cli-git-credential')).toBe('git-credential')
  })
})

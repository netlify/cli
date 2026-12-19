import { describe, expect, test } from 'vitest'

import { parseCommitRef } from '../../../src/utils/validation.js'

describe('parseCommitRef', () => {
  test('accepts a full commit SHA', () => {
    expect(parseCommitRef('0123456789abcdef0123456789abcdef01234567')).toBe('0123456789abcdef0123456789abcdef01234567')
  })

  test('lower-cases an upper-case commit SHA', () => {
    expect(parseCommitRef('0123456789ABCDEF0123456789ABCDEF01234567')).toBe('0123456789abcdef0123456789abcdef01234567')
  })

  test.each([
    ['an empty value', ''],
    ['a branch name', 'main'],
    ['an abbreviated SHA', '0123456'],
    ['a SHA that is one character short', '0123456789abcdef0123456789abcdef0123456'],
    ['a SHA that is one character long', '0123456789abcdef0123456789abcdef012345678'],
    ['a value with a character that is not hex', 'g123456789abcdef0123456789abcdef01234567'],
    ['a SHA followed by a newline', '0123456789abcdef0123456789abcdef01234567\n'],
  ])('rejects %s', (_description, value) => {
    expect(() => parseCommitRef(value)).toThrow('--commit-ref must be a full 40-character commit SHA')
  })
})

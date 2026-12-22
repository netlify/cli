import { InvalidArgumentError } from 'commander'
import { describe, expect, it } from 'vitest'

import { validateGitRef } from '../../../../src/utils/validation.js'

describe('validateGitRef', () => {
  it.each([
    'main',
    'feature/some/branch',
    'v1.2.3',
    'release@2024',
    'abc1234',
    '0123456789abcdef0123456789abcdef01234567',
    'ünïcode-branch',
  ])('accepts %j', (ref) => {
    expect(validateGitRef(ref)).toBe(ref)
  })

  it.each(['', '-', '-b', '--upload-pack=evil', ' ', 'my branch', ' main', 'main\n', 'a\tb', 'a\0b', 'a\u007Fb'])(
    'rejects %j',
    (ref) => {
      expect(() => validateGitRef(ref)).toThrow(InvalidArgumentError)
    },
  )
})

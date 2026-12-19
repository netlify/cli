import { join } from 'path'

import { describe, expect, test } from 'vitest'

import { normalizePath, stringifyDeployError } from '../../../../src/utils/deploy/util.js'

describe('normalizePath', () => {
  test('normalizes relative file paths', () => {
    const input = join('foo', 'bar', 'baz.js')
    expect(normalizePath(input)).toBe('foo/bar/baz.js')
  })

  test('normalizePath should throw the error if name is invalid', () => {
    expect(() => normalizePath('invalid name#')).toThrow()
    expect(() => normalizePath('invalid name?')).toThrow()
    expect(() => normalizePath('??')).toThrow()
    expect(() => normalizePath('#')).toThrow()
  })
})

describe('stringifyDeployError', () => {
  test('redacts the Authorization header of a failed request', () => {
    const error = Object.assign(new Error('request to https://api.netlify.com/api/v1/deploys failed'), {
      name: 'FetchError',
      url: 'https://api.netlify.com/api/v1/deploys/123/files/index.html',
      data: {
        method: 'PUT',
        headers: { 'User-agent': 'netlify-cli', Authorization: 'Bearer nfc_secret_token' },
        body: '',
      },
    })

    const output = stringifyDeployError(error)

    expect(output).not.toContain('nfc_secret_token')
    expect(output).toContain('"Authorization": "[REDACTED]"')
    expect(output).toContain('"method": "PUT"')
    expect(output).toContain('"url": "https://api.netlify.com/api/v1/deploys/123/files/index.html"')
  })
})

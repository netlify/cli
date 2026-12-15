import { Readable, Writable } from 'stream'
import { describe, expect, it, vi } from 'vitest'

import { parseGitCredentialInput, writeCredentials } from '../../../../src/commands/git-credential/git-credential.js'
import { getNetlifyGitHost } from '../../../../src/utils/netlify-git.js'

describe('git-credential command', () => {
  describe('parseGitCredentialInput', () => {
    it('parses git credential input format', async () => {
      const input = new Readable({
        read() {
          this.push('protocol=https\n')
          this.push('host=git.netlify.com\n')
          this.push('path=/test/repo.git\n')
          this.push('\n')
          this.push(null)
        },
      })

      const result = await parseGitCredentialInput(input)

      expect(result).toEqual({
        protocol: 'https',
        host: 'git.netlify.com',
        path: '/test/repo.git',
      })
    })

    it('handles values with equals signs', async () => {
      const input = new Readable({
        read() {
          this.push('protocol=https\n')
          this.push('host=example.com\n')
          this.push('username=test=user\n')
          this.push('\n')
          this.push(null)
        },
      })

      const result = await parseGitCredentialInput(input)

      expect(result.username).toBe('test=user')
    })

    it('stops at empty line', async () => {
      const input = new Readable({
        read() {
          this.push('protocol=https\n')
          this.push('\n')
          this.push('host=should-not-be-included\n')
          this.push(null)
        },
      })

      const result = await parseGitCredentialInput(input)

      expect(result).toEqual({
        protocol: 'https',
      })
      expect(result.host).toBeUndefined()
    })
  })

  describe('writeCredentials', () => {
    it('writes credentials in git credential format', () => {
      const output: string[] = []
      const mockOutput = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          output.push(chunk.toString())
          callback()
        },
      })

      writeCredentials(mockOutput, 'my-test-token')

      expect(output.join('')).toBe('username=x-access-token\npassword=my-test-token\n')
    })
  })

  describe('getNetlifyGitHost', () => {
    it('is git.netlify.com by default', () => {
      expect(getNetlifyGitHost()).toBe('git.netlify.com')
    })

    it('can be overridden with NETLIFY_GIT_HOST', () => {
      vi.stubEnv('NETLIFY_GIT_HOST', 'git.staging.example')
      expect(getNetlifyGitHost()).toBe('git.staging.example')
      vi.unstubAllEnvs()
    })
  })
})

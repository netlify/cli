import { describe, expect, test, vi } from 'vitest'

import {
  USER_AGENT,
  getRequestUserAgent,
  isBrokenPipe,
  log,
  normalizeConfig,
} from '../../../src/utils/command-helpers.js'
import { createConfig } from '../../integration/utils/config.js'

describe('normalizeConfig', () => {
  test('should remove publish and publishOrigin property if publishOrigin is "default"', () => {
    const config = createConfig({ build: { publish: 'a', publishOrigin: 'default' } })
    const { publish, publishOrigin, ...build } = config.build

    expect(normalizeConfig(config)).toEqual({ ...config, build })
  })

  test('should return same config object if publishOrigin is not "default"', () => {
    const config = createConfig({ build: { publish: 'a', publishOrigin: 'b' } })

    expect(normalizeConfig(config)).toBe(config)
  })
})

describe('isBrokenPipe', () => {
  test('matches EPIPE and destroyed stream codes', () => {
    expect(isBrokenPipe({ code: 'EPIPE' })).toBe(true)
    expect(isBrokenPipe({ code: 'ERR_STREAM_DESTROYED' })).toBe(true)
    expect(isBrokenPipe({ code: 'EIO' })).toBe(false)
    expect(isBrokenPipe(null)).toBe(false)
  })
})

describe('log', () => {
  test('exits 0 when stdout write throws EPIPE', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => {
      const err = new Error('broken pipe') as NodeJS.ErrnoException
      err.code = 'EPIPE'
      throw err
    })
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited')
    })

    expect(() => {
      log('hello')
    }).toThrow('exited')
    expect(exit).toHaveBeenCalledWith(0)

    write.mockRestore()
    exit.mockRestore()
  })
})

describe('getRequestUserAgent', () => {
  test('appends only the agent name, without its version or source', () => {
    expect(getRequestUserAgent({ AI_AGENT: 'claude-code@2.1.0' })).toBe(`${USER_AGENT} agent/claude`)
  })

  test('returns the User-Agent unchanged when no agent is detected', () => {
    expect(getRequestUserAgent({})).toBe(USER_AGENT)
  })
})

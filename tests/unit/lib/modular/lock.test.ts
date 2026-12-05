import { existsSync } from 'fs'
import { mkdir, mkdtemp, rm, utimes } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { withLock } from '../../../../src/lib/modular/lock.js'

describe('withLock', () => {
  let directory: string
  let lockPath: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'netlify-cli-lock-'))
    lockPath = join(directory, 'install.lock')
  })

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true })
  })

  test('holds the lock while the function runs and releases it after', async () => {
    const result = await withLock(lockPath, () => Promise.resolve(existsSync(lockPath)))

    expect(result).toBe(true)
    expect(existsSync(lockPath)).toBe(false)
  })

  test('releases the lock when the function throws', async () => {
    await expect(withLock(lockPath, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')

    expect(existsSync(lockPath)).toBe(false)
  })

  test('makes a second caller wait for the first', async () => {
    const events: string[] = []
    const firstCanFinish = Promise.withResolvers<undefined>()
    let onWaitCalls = 0

    const firstStarted = Promise.withResolvers<undefined>()

    const first = withLock(lockPath, async () => {
      events.push('first starts')
      firstStarted.resolve(undefined)
      await firstCanFinish.promise
      events.push('first ends')
    })
    await firstStarted.promise
    const second = withLock(
      lockPath,
      () => {
        events.push('second runs')
        return Promise.resolve()
      },
      {
        onWait: () => {
          onWaitCalls += 1
          firstCanFinish.resolve(undefined)
        },
      },
    )

    await Promise.all([first, second])

    expect(events).toEqual(['first starts', 'first ends', 'second runs'])
    expect(onWaitCalls).toBe(1)
  })

  test('takes over a lock whose holder stopped touching it', async () => {
    await mkdir(lockPath)
    const longAgo = new Date(Date.now() - 120_000)
    await utimes(lockPath, longAgo, longAgo)

    const result = await withLock(lockPath, () => Promise.resolve('ran'))

    expect(result).toBe('ran')
  })

  test('gives up when a live holder keeps the lock for too long', async () => {
    await mkdir(lockPath)

    await expect(withLock(lockPath, () => Promise.resolve(), { timeout: 300 })).rejects.toThrow(
      /Timed out waiting for the lock/,
    )
  })
})

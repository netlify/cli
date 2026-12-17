import { spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'fs/promises'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import process from 'process'
import { setTimeout as sleep } from 'timers/promises'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { withLock } from '../../../../src/lib/modular/lock.js'

const LEFT_BEHIND = 'left-behind'

/** Returns the id of a process that has ended. */
const getEndedProcessID = () => spawnSync(process.execPath, ['--eval', '']).pid

describe('withLock', () => {
  let directory: string
  let lockPath: string

  /** Leaves a lock behind, like a process that stopped without releasing it. */
  const leaveLock = async (pid: number) => {
    await mkdir(lockPath)
    await writeFile(join(lockPath, LEFT_BEHIND), JSON.stringify({ pid, hostname: hostname() }))
  }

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
    expect(await readdir(directory)).toEqual([])
  })

  test('releases the lock when the function throws', async () => {
    await expect(withLock(lockPath, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')

    expect(await readdir(directory)).toEqual([])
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

  test('takes over a lock whose owner has ended', async () => {
    await leaveLock(getEndedProcessID())
    let onWaitCalls = 0

    const result = await withLock(lockPath, () => Promise.resolve('ran'), {
      onWait: () => {
        onWaitCalls += 1
      },
    })

    expect(result).toBe('ran')
    expect(onWaitCalls).toBe(0)
  })

  test('takes over a lock whose owner is running but stopped touching it', async () => {
    await leaveLock(process.pid)

    const result = await withLock(lockPath, () => Promise.resolve('ran'), { staleAfterPolls: 2 })

    expect(result).toBe('ran')
  })

  test('gives up when a live owner keeps the lock for too long', async () => {
    await leaveLock(process.pid)

    await expect(withLock(lockPath, () => Promise.resolve(), { timeout: 300 })).rejects.toThrow(
      /Timed out waiting for the lock/,
    )

    expect(await readdir(directory)).toEqual(['install.lock'])
    expect(await readdir(lockPath)).toEqual([LEFT_BEHIND])
  })

  test('leaves a lock alone that someone else took over while the function ran', async () => {
    await withLock(lockPath, async () => {
      await rm(lockPath, { force: true, recursive: true })
      await leaveLock(process.pid)
    })

    expect(await readdir(lockPath)).toEqual([LEFT_BEHIND])
  })

  test('lets one caller at a time take over a lock that was left behind', async () => {
    await leaveLock(getEndedProcessID())
    let running = 0
    let mostRunning = 0
    let runs = 0

    const work = async () => {
      running += 1
      mostRunning = Math.max(mostRunning, running)
      await sleep(20)
      running -= 1
      runs += 1
    }

    await Promise.all(Array.from({ length: 8 }, () => withLock(lockPath, work)))

    expect(runs).toBe(8)
    expect(mostRunning).toBe(1)
  })
})

import { rmSync } from 'fs'
import { mkdir, rm, stat, utimes } from 'fs/promises'
import process from 'process'
import { setTimeout as sleep } from 'timers/promises'

const HEARTBEAT_INTERVAL = 5_000
const STALE_AFTER = 60_000
const POLL_INTERVAL = 250
const DEFAULT_TIMEOUT = 10 * 60_000

type LockOptions = {
  /** Called once, the first time we find the lock taken. */
  onWait?: () => void
  timeout?: number
}

const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code

/** Returns how long ago the lock holder last showed it was alive, or null if the lock is gone. */
const getLockAge = async (lockPath: string): Promise<number | null> => {
  try {
    const { mtimeMs } = await stat(lockPath)

    return Date.now() - mtimeMs
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

/** Tries to take the lock, and tells whether we got it. */
const tryLock = async (lockPath: string) => {
  try {
    await mkdir(lockPath)

    return true
  } catch (error) {
    if (hasCode(error, 'EEXIST')) {
      return false
    }
    throw error
  }
}

/**
 * Runs a function while holding a lock that other processes respect. The lock
 * is a directory, because creating one either succeeds or fails as a whole.
 */
export const withLock = async <T>(lockPath: string, run: () => Promise<T>, options: LockOptions = {}): Promise<T> => {
  const { onWait, timeout = DEFAULT_TIMEOUT } = options
  const deadline = Date.now() + timeout
  let hasWaited = false

  while (!(await tryLock(lockPath))) {
    // A holder that stopped touching the lock has died, so we take the lock over.
    const age = await getLockAge(lockPath)
    if (age !== null && age > STALE_AFTER) {
      await rm(lockPath, { force: true, recursive: true })
      continue
    }

    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for the lock at ${lockPath}`)
    }
    if (!hasWaited) {
      hasWaited = true
      onWait?.()
    }
    await sleep(POLL_INTERVAL)
  }

  // We touch the lock while we work, so others can tell that we are still alive.
  const heartbeat = setInterval(() => {
    const now = new Date()
    utimes(lockPath, now, now).catch(() => undefined)
  }, HEARTBEAT_INTERVAL)
  heartbeat.unref()

  const releaseOnExit = () => {
    rmSync(lockPath, { force: true, recursive: true })
  }
  process.once('exit', releaseOnExit)

  try {
    return await run()
  } finally {
    clearInterval(heartbeat)
    process.off('exit', releaseOnExit)
    await rm(lockPath, { force: true, recursive: true })
  }
}

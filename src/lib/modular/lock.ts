// We let one CLI process at a time do a piece of work here. The lock is a
// directory that holds one file. We name that file after the owner of the lock,
// and we write in it which process the owner is.
import { randomUUID } from 'crypto'
import { rmSync, rmdirSync } from 'fs'
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, utimes, writeFile } from 'fs/promises'
import { hostname } from 'os'
import { join } from 'path'
import process from 'process'
import { setTimeout as sleep } from 'timers/promises'

const HEARTBEAT_INTERVAL = 5_000
const POLL_INTERVAL = 250
const DEFAULT_TIMEOUT = 10 * 60_000

// One minute of polls. We count polls and not time, because time also passes
// while a machine sleeps, and then the owner of the lock sleeps too.
const DEFAULT_STALE_AFTER_POLLS = 60_000 / POLL_INTERVAL

// The error codes we get when we move a directory over one that has a file in
// it. On Windows we get `EPERM`.
const TAKEN_CODES = ['EEXIST', 'ENOTEMPTY', 'EPERM']

type LockOptions = {
  /** Called once, the first time we find the lock taken. */
  onWait?: () => void
  timeout?: number
  /** How many times in a row we may find the same heartbeat before we take the lock over. */
  staleAfterPolls?: number
}

type Owner = { pid: number; hostname: string }

/** What we saw the last time we looked at a lock that someone else holds. */
type Sighting = { name: string; heartbeat: number; polls: number }

const hasCode = (error: unknown, code: string) => error instanceof Error && 'code' in error && error.code === code

/** Tells whether a process with this id is running on this machine. */
const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    // We may not signal a process of another user, but then it does exist.
    return hasCode(error, 'EPERM')
  }
}

/** Reads which process owns a lock. Returns null when we can't read that from the owner file. */
const readOwner = async (ownerPath: string) => {
  try {
    return JSON.parse(await readFile(ownerPath, 'utf8')) as Owner | null
  } catch {
    return null
  }
}

/**
 * Removes the lock of one owner. We delete the owner file first and the
 * directory after. Removing a directory only works on an empty one, so we never
 * remove a lock that someone else took in the meantime.
 */
const removeLock = async (lockPath: string, name: string) => {
  await rm(join(lockPath, name), { force: true })
  await rmdir(lockPath).catch(() => undefined)
}

/** Tries to take the lock by moving our draft of it into place, and tells whether we got it. */
const tryLock = async (draftPath: string, lockPath: string) => {
  try {
    await rename(draftPath, lockPath)

    return true
  } catch (error) {
    if (TAKEN_CODES.some((code) => hasCode(error, code))) {
      return false
    }
    throw error
  }
}

/** Finds the owner file of a lock, and when its owner last touched it. */
const findOwnerFile = async (lockPath: string) => {
  try {
    const names = await readdir(lockPath)
    if (names.length === 0) {
      // Someone was removing this lock when they stopped, so we finish that.
      await rmdir(lockPath)

      return null
    }
    const { mtimeMs } = await stat(join(lockPath, names[0]))

    return { name: names[0], heartbeat: mtimeMs }
  } catch {
    // The lock changed while we looked at it.
    return null
  }
}

/**
 * Looks at a lock that someone else holds, and removes it when its owner is
 * gone. Returns what we saw, or null when there is no owner to wait for.
 */
const checkHolder = async (
  lockPath: string,
  previous: Sighting | null,
  staleAfterPolls: number,
): Promise<Sighting | null> => {
  const found = await findOwnerFile(lockPath)
  if (found === null) {
    return null
  }

  const { name, heartbeat } = found
  const polls = previous?.name === name && previous.heartbeat === heartbeat ? previous.polls + 1 : 1

  // We only know about processes on this machine. For an owner on another one,
  // or one whose process id went to a new process, we watch the heartbeat.
  const owner = await readOwner(join(lockPath, name))
  const hasOwnerEnded = owner?.hostname === hostname() && !isRunning(owner.pid)

  if (hasOwnerEnded || polls > staleAfterPolls) {
    await removeLock(lockPath, name)

    return null
  }

  return { name, heartbeat, polls }
}

/**
 * Runs a function while holding a lock that other processes respect. We take
 * over a lock when its owner has ended, or has stopped touching it.
 */
export const withLock = async <T>(lockPath: string, run: () => Promise<T>, options: LockOptions = {}): Promise<T> => {
  const { onWait, timeout = DEFAULT_TIMEOUT, staleAfterPolls = DEFAULT_STALE_AFTER_POLLS } = options
  const deadline = Date.now() + timeout
  const name = randomUUID()
  const ownerPath = join(lockPath, name)

  // We write our lock next to the real one, and then move it into place. That
  // way nobody ever sees a lock without its owner file.
  const draftPath = `${lockPath}.${name}`
  await mkdir(draftPath)
  await writeFile(join(draftPath, name), JSON.stringify({ pid: process.pid, hostname: hostname() }))

  try {
    let sighting: Sighting | null = null
    let hasWaited = false

    while (!(await tryLock(draftPath, lockPath))) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for the lock at ${lockPath}`)
      }
      sighting = await checkHolder(lockPath, sighting, staleAfterPolls)
      if (sighting !== null && !hasWaited) {
        hasWaited = true
        onWait?.()
      }
      await sleep(POLL_INTERVAL)
    }
  } finally {
    await rm(draftPath, { force: true, recursive: true })
  }

  // We touch our owner file while we work, so others can tell that we are still alive.
  const heartbeat = setInterval(() => {
    const now = new Date()
    utimes(ownerPath, now, now).catch(() => undefined)
  }, HEARTBEAT_INTERVAL)
  heartbeat.unref()

  const releaseOnExit = () => {
    rmSync(ownerPath, { force: true })
    try {
      rmdirSync(lockPath)
    } catch {
      // Someone else has the lock now, so we leave it.
    }
  }
  process.once('exit', releaseOnExit)

  try {
    return await run()
  } finally {
    clearInterval(heartbeat)
    process.off('exit', releaseOnExit)
    await removeLock(lockPath, name)
  }
}

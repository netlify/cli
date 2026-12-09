import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { SessionExistsError } from './types.js'

export const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  )

export const listFiles = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return listFiles(path)
      return entry.isFile() ? [path] : []
    }),
  )
  return nested.flat()
}

export const parseLines = (text: string) =>
  text.split('\n').flatMap((line) => {
    if (!line.trim()) return []
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })

const latestTimestamp = async (file: string) =>
  parseLines(await readFile(file, 'utf8')).reduce(
    (latest, entry) => Math.max(latest, typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) || 0 : 0),
    0,
  )

export const newest = async (files: string[]) => {
  const stamps = await Promise.all(files.map(latestTimestamp))
  return files[stamps.indexOf(Math.max(...stamps))]
}

export const writeFileSafely = async (target: string, content: Buffer | string, force?: boolean) => {
  if (!force && (await exists(target))) {
    if ((await readFile(target)).equals(Buffer.from(content))) return
    throw new SessionExistsError(target)
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, { flag: force ? 'w' : 'wx' })
}

export const copyTree = async (source: string, target: string, force?: boolean, skip?: (file: string) => boolean) => {
  const files = (await listFiles(source)).filter((file) => !skip?.(relative(source, file)))
  for (const file of files) {
    await writeFileSafely(join(target, relative(source, file)), await readFile(file), force)
  }
  return files.length > 0
}

export const dataHome = (home: string, env: NodeJS.ProcessEnv) => env.XDG_DATA_HOME ?? join(home, '.local', 'share')

export const transcriptPrinter = (transcript: string, agent: string) => async (out: Writable) => {
  if (!(await exists(transcript))) throw new Error(`This run has no ${agent} transcript to print.`)
  await pipeline(createReadStream(transcript), out, { end: false })
}

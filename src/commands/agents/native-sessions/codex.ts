import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { listFiles, newest, parseLines, writeFileSafely } from './files.js'
import type { DetectSession } from './types.js'

const LOCAL_PROVIDER = 'openai'

// Runs use a model provider that a local Codex does not have.
const useLocalProvider = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(useLocalProvider)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === 'model_provider' || key === 'model_provider_id' ? LOCAL_PROVIDER : useLocalProvider(entry),
    ]),
  )
}

export const detectCodex: DetectSession = async (root) => {
  const rollouts = (await listFiles(join(root, 'sessions'))).filter((file) =>
    /^rollout-.+\.jsonl$/.test(basename(file)),
  )
  if (rollouts.length === 0) return undefined
  const rollout = await newest(rollouts)
  const lines = parseLines(await readFile(rollout, 'utf8'))
  const meta = lines.find((line) => line.type === 'session_meta')?.payload as { id?: string } | undefined
  if (!meta?.id) return undefined
  const { id } = meta
  return {
    agent: 'codex',
    id,
    writeTranscript: (out) => pipeline(createReadStream(rollout), out, { end: false }),
    install: async ({ force, home = homedir(), env = process.env }) => {
      const codexHome = env.CODEX_HOME ?? join(home, '.codex')
      const target = join(codexHome, relative(root, rollout))
      const content = lines.map((line) => JSON.stringify(useLocalProvider(line))).join('\n')
      await writeFileSafely(target, `${content}\n`, force)
      return { paths: [target], command: ['codex', 'resume', id], env: {} }
    },
  }
}

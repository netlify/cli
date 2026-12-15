import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

import { copyTree, listFiles, transcriptPrinter, writeFileSafely } from './files.js'
import type { DetectSession } from './types.js'

export const detectAntigravity: DetectSession = async (root) => {
  const conversations = (await listFiles(join(root, 'conversations'))).filter((file) => file.endsWith('.db'))
  if (conversations.length === 0) return undefined
  const sizes = await Promise.all(conversations.map(async (file) => (await readFile(file)).length))
  const conversation = conversations[sizes.indexOf(Math.max(...sizes))]
  const id = basename(conversation, '.db')
  const brain = join(root, 'brain', id)
  return {
    agent: 'antigravity',
    id,
    writeTranscript: transcriptPrinter(
      join(brain, '.system_generated', 'logs', 'transcript_full.jsonl'),
      'Antigravity',
    ),
    install: async ({ force, home = homedir() }) => {
      const target = join(home, '.gemini', 'antigravity-cli')
      const paths = [join(target, 'conversations', `${id}.db`)]
      await writeFileSafely(paths[0], await readFile(conversation), force)
      if (await copyTree(brain, join(target, 'brain', id), force)) paths.push(join(target, 'brain', id))
      return { paths, command: ['agy', '--conversation', id], env: {} }
    },
  }
}

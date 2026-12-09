import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'

import { copyTree, dataHome, listFiles, transcriptPrinter } from './files.js'
import type { DetectSession } from './types.js'

const RUNTIME_FILES = /(^|[/\\])(\.session\.lock|\.spool)([/\\]|$)/

// Session ids are UUIDv7, so the last in sort order is the newest.
export const detectMuse: DetectSession = async (root) => {
  const sessions = join(root, 'sessions')
  const transcripts = (await listFiles(sessions))
    .map((file) => relative(sessions, file))
    .filter((file) => /^\d{4}[/\\]\d{2}[/\\]\d{2}[/\\][^/\\]+[/\\]session\.jsonl$/.test(file))
    .sort((a, b) => basename(dirname(a)).localeCompare(basename(dirname(b))))
  const latest = transcripts.at(-1)
  if (!latest) return undefined
  const sessionDir = dirname(latest)
  const id = basename(sessionDir)
  const view = join('.msp-view-v1', id)
  return {
    agent: 'muse',
    id,
    writeTranscript: transcriptPrinter(join(sessions, latest), 'Muse'),
    install: async ({ force, home = homedir(), env = process.env }) => {
      const target = join(dataHome(home, env), 'muse', 'sessions')
      const paths = [join(target, sessionDir)]
      await copyTree(join(sessions, sessionDir), paths[0], force, (file) => RUNTIME_FILES.test(file))
      if (await copyTree(join(sessions, view), join(target, view), force)) paths.push(join(target, view))
      return { paths, command: ['muse', 'resume', id], env: {} }
    },
  }
}

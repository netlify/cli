import { createReadStream } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { copyTree, listFiles, newest, writeFileSafely } from './files.js'
import type { DetectSession } from './types.js'

// Claude Code names a project's folder after its path, with each non-alphanumeric character as `-`.
export const claudeProjectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-')

export const detectClaude: DetectSession = async (root) => {
  const projects = join(root, 'projects')
  const transcripts = (await listFiles(projects)).filter((file) =>
    /^[^/\\]+[/\\][\da-f-]{36}\.jsonl$/.test(relative(projects, file)),
  )
  if (transcripts.length === 0) return undefined
  const transcript = await newest(transcripts)
  const id = basename(transcript, '.jsonl')
  return {
    agent: 'claude',
    id,
    writeTranscript: (out) => pipeline(createReadStream(transcript), out, { end: false }),
    install: async ({ cwd, force, home = homedir(), env = process.env }) => {
      const configDir = env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')
      const target = join(configDir, 'projects', claudeProjectDirName(await realpath(cwd)))
      const paths = [join(target, `${id}.jsonl`)]
      await writeFileSafely(paths[0], await readFile(transcript), force)
      if (await copyTree(join(dirname(transcript), id), join(target, id), force)) paths.push(join(target, id))
      return { paths, command: ['claude', '--resume', id], env: {} }
    },
  }
}

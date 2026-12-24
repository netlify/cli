import { detectAntigravity } from './antigravity.js'
import { detectClaude } from './claude.js'
import { detectCodex } from './codex.js'
import { detectMuse } from './muse.js'
import { detectOpencode } from './opencode.js'
import type { NativeSession } from './types.js'

export { claudeProjectDirName } from './claude.js'
export { copyTree } from './files.js'
export * from './types.js'

const DETECTORS = [detectClaude, detectCodex, detectMuse, detectAntigravity, detectOpencode]

export const detectNativeSession = async (root: string): Promise<NativeSession | undefined> => {
  for (const detect of DETECTORS) {
    const session = await detect(root)
    if (session) return session
  }
  return undefined
}

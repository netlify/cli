import type { Writable } from 'node:stream'

export type NativeAgent = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'muse'

export interface InstallContext {
  cwd: string
  runId: string
  force?: boolean
  home?: string
  env?: NodeJS.ProcessEnv
}

export interface InstalledSession {
  paths: string[]
  command: string[]
  env: Record<string, string>
}

export interface NativeSession {
  agent: NativeAgent
  id: string
  install: (context: InstallContext) => Promise<InstalledSession>
  writeTranscript: (out: Writable) => Promise<void>
}

export type DetectSession = (root: string) => Promise<NativeSession | undefined>

export class SessionExistsError extends Error {
  constructor(path: string) {
    super(`${path} already exists and differs from the run's copy. Pass --force to replace it.`)
    this.name = 'SessionExistsError'
  }
}

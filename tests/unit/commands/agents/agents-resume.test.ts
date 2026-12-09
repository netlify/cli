import { describe, expect, test } from 'vitest'

import { formatCommand } from '../../../../src/commands/agents/agents-resume.js'

describe('formatCommand', () => {
  const installed = {
    paths: [],
    command: ['opencode', '--session', 'ses_1'],
    env: { OPENCODE_DB: "/home/me/it's/run.db" },
  }

  test('sets the environment inline for POSIX shells', () => {
    expect(formatCommand(installed, 'linux')).toBe(`OPENCODE_DB="/home/me/it's/run.db" opencode --session ses_1`)
  })

  test('sets the environment with PowerShell syntax on Windows', () => {
    expect(formatCommand({ ...installed, env: { OPENCODE_DB: "C:\\Users\\me\\it's.db" } }, 'win32')).toBe(
      `$env:OPENCODE_DB='C:\\Users\\me\\it''s.db'; opencode --session ses_1`,
    )
  })

  test('leaves commands without environment alone', () => {
    expect(formatCommand({ paths: [], command: ['claude', '--resume', 'abc'], env: {} }, 'win32')).toBe(
      'claude --resume abc',
    )
  })
})

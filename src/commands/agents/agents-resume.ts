import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import type { OptionValues } from 'commander'

import { chalk, log, logAndThrowError, logJson, warn } from '../../utils/command-helpers.js'
import execa from '../../utils/execa.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import { extractZip } from '../../utils/zip.js'
import type BaseCommand from '../base-command.js'
import { copyTree, detectNativeSession, type InstalledSession, type NativeSession } from './native-sessions/index.js'
import { shellQuote } from './output.js'
import { createRunsClient, isStopped } from './runs.js'
import type { AgentRunnerSession } from './types.js'
import { getAgentName } from './utils.js'

interface AgentResumeOptions extends OptionValues {
  session?: string
  stdout?: boolean
  output?: string
  force?: boolean
  json?: boolean
}

const powershellQuote = (value: string) => `'${value.replaceAll("'", "''")}'`

const inShell = (installed: InstalledSession) =>
  process.platform === 'win32' && Object.keys(installed.env).length > 0 ? ' in PowerShell' : ''

export const formatCommand = ({ command, env }: InstalledSession, platform = process.platform) => {
  if (platform === 'win32') {
    return [
      ...Object.entries(env).map(([name, value]) => `$env:${name}=${powershellQuote(value)};`),
      ...command.map((arg) => (/^[\w@+=:,./-]+$/.test(arg) ? arg : powershellQuote(arg))),
    ].join(' ')
  }
  return [
    ...Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}`),
    ...command.map(shellQuote),
  ].join(' ')
}

const launch = async (installed: InstalledSession, cwd: string, agent: string) => {
  const [file, ...args] = installed.command
  try {
    await execa(file, args, { cwd, env: installed.env, stdio: 'inherit' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    warn(`The ${agent} CLI is not installed. Install it, then run${inShell(installed)}: ${formatCommand(installed)}`)
  }
}

export const agentsResume = async (id: string, options: AgentResumeOptions, command: BaseCommand) => {
  if (options.stdout && options.output) {
    return logAndThrowError('Use either --stdout or --output, not both.')
  }
  await command.authenticate()
  const runs = createRunsClient(command.netlify)
  const cwd = command.workingDir

  let session: AgentRunnerSession
  let archive: Buffer | undefined
  try {
    session = await runs.resolveSession(id, options.session)
    const url = await runs.getNativeSessionUrl(id, session.id)
    if (url) archive = await runs.download(url)
  } catch (error) {
    return logAndThrowError(`Failed to read the agent's conversation: ${(error as Error).message}`)
  }
  if (!archive) {
    return logAndThrowError(
      isStopped(session)
        ? `Agent run ${id} has no saved conversation.`
        : `Agent run ${id} has no saved conversation yet. The agent saves it when a session ends; try again then.`,
    )
  }

  const work = await mkdtemp(join(tmpdir(), 'netlify-agent-session-'))
  try {
    const zipPath = join(work, 'session.zip')
    await writeFile(zipPath, archive)

    const root = join(work, 'files')
    await extractZip(zipPath, { dir: root })

    if (options.output) {
      const output = resolve(cwd, options.output)
      try {
        await copyTree(root, output, options.force)
      } catch (error) {
        return logAndThrowError((error as Error).message)
      }
      const result = { run_id: id, session_id: session.id, output }
      if (options.json) logJson(result)
      else log(`${chalk.green('✓')} Saved the agent's session files to ${chalk.cyan(output)}`)
      return result
    }

    const native: NativeSession | undefined = await detectNativeSession(root)
    if (!native) {
      return logAndThrowError(
        `This run's agent cannot be resumed locally. Get its raw session files with --output <dir>.`,
      )
    }

    if (options.stdout) {
      await native.writeTranscript(process.stdout)
      return
    }

    const agentName = getAgentName(native.agent)
    if (!isStopped(session)) {
      warn(`The agent is still working. This is its conversation up to the last session that finished.`)
    }

    let installed: InstalledSession
    try {
      installed = await native.install({ cwd, runId: id, force: options.force })
    } catch (error) {
      return logAndThrowError((error as Error).message)
    }
    const resumeCommand = formatCommand(installed)
    const result = {
      run_id: id,
      session_id: session.id,
      agent: native.agent,
      native_session_id: native.id,
      installed: installed.paths,
      resume_command: resumeCommand,
      resume_shell: process.platform === 'win32' ? 'powershell' : 'sh',
    }

    if (options.json) {
      logJson(result)
      return result
    }
    if (!isInteractive()) {
      log(`${chalk.green('✓')} Saved the ${agentName} conversation of agent run ${chalk.cyan(id)}`)
      log(`  Resume it${inShell(installed)}: ${chalk.cyan(resumeCommand)}`)
      return result
    }
    log(`${chalk.green('✓')} Resuming the ${agentName} conversation of agent run ${chalk.cyan(id)}…`)
    await launch(installed, cwd, agentName)
    return result
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

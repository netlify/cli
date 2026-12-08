import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import type { OptionValues } from 'commander'

import { chalk, log, logAndThrowError, logJson, warn } from '../../utils/command-helpers.js'
import execa from '../../utils/execa.js'
import type BaseCommand from '../base-command.js'
import { handoffPath, renderHandoff, writeHandoff } from './handoff.js'
import { createRunsClient } from './runs.js'
import type { AgentRunner, AgentRunnerSession } from './types.js'

interface AgentPullOptions extends OptionValues {
  branch?: string
  session?: string
  exclude?: string[]
  commit?: boolean
  json?: boolean
}

const git = async (cwd: string, args: string[]) => (await execa('git', args, { cwd })).stdout.trim()

const gitSucceeds = async (cwd: string, args: string[]) => {
  try {
    await execa('git', args, { cwd })
    return true
  } catch {
    return false
  }
}

const resolveBase = async (repoRoot: string, sha: string | undefined): Promise<{ base: string; found: boolean }> => {
  if (sha) {
    if (await gitSucceeds(repoRoot, ['cat-file', '-e', `${sha}^{commit}`])) return { base: sha, found: true }
    if (
      (await gitSucceeds(repoRoot, ['fetch', '--quiet', 'origin', sha])) &&
      (await gitSucceeds(repoRoot, ['cat-file', '-e', `${sha}^{commit}`]))
    ) {
      return { base: sha, found: true }
    }
  }
  return { base: await git(repoRoot, ['rev-parse', 'HEAD']), found: false }
}

const applyDiff = async (repoRoot: string, diff: string, exclude: string[]) => {
  const dir = await mkdtemp(join(tmpdir(), 'netlify-agent-run-'))
  const patchFile = join(dir, 'changes.diff')
  try {
    await writeFile(patchFile, diff.endsWith('\n') ? diff : `${diff}\n`)
    await execa(
      'git',
      ['apply', '--3way', '--whitespace=nowarn', ...exclude.map((pattern) => `--exclude=${pattern}`), patchFile],
      { cwd: repoRoot },
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const CONFLICT_PATTERNS = [
  /^Applied patch to '(.+)' with conflicts\.$/,
  /^error: (.+): patch does not apply$/,
  /^error: (.+): already exists in working directory$/,
  /^error: (.+): does not exist in index$/,
]

const failedPaths = (stderr: string) => [
  ...new Set(
    stderr.split('\n').flatMap((line) => {
      const match = CONFLICT_PATTERNS.map((pattern) => pattern.exec(line.trim())).find(Boolean)
      return match ? [match[1]] : []
    }),
  ),
]

export const agentsPull = async (id: string, options: AgentPullOptions, command: BaseCommand) => {
  await command.authenticate()
  const { siteInfo } = command.netlify
  const runs = createRunsClient(command.netlify)
  const cwd = command.workingDir

  let repoRoot: string
  try {
    repoRoot = await git(cwd, ['rev-parse', '--show-toplevel'])
  } catch {
    return logAndThrowError('agents:pull needs a git repository. Run it inside your project checkout.')
  }
  if (await git(repoRoot, ['status', '--porcelain', '--untracked-files=no'])) {
    return logAndThrowError(
      'Your working tree has uncommitted changes. Commit or stash them before pulling an agent run.',
    )
  }

  let runner: AgentRunner
  let sessions: AgentRunnerSession[]
  let diff: string
  try {
    runner = await runs.getRun(id)
    sessions = await runs.listSessions(id)
    diff = options.session ? await runs.getSessionDiff(id, options.session, 'cumulative') : await runs.getRunDiff(id)
  } catch (error) {
    return logAndThrowError(`Failed to read the agent run: ${(error as Error).message}`)
  }
  if (options.session) {
    const cutoff = sessions.findIndex((session) => session.id === options.session)
    if (cutoff === -1) return logAndThrowError(`Session ${options.session} is not part of agent run ${id}`)
    sessions = sessions.slice(0, cutoff + 1)
  }

  const branch = options.branch ?? `agents/${id}`
  if (await gitSucceeds(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) {
    return logAndThrowError(`Branch ${branch} already exists. Pick another name with --branch.`)
  }

  const startBranch = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')
  const startRef = startBranch || (await git(repoRoot, ['rev-parse', 'HEAD']))
  const { base, found: baseFound } = await resolveBase(repoRoot, runner.sha)
  const exclude = options.exclude ?? []

  await git(repoRoot, ['switch', '--quiet', '--create', branch, base])
  let committed = false
  let commitError: string | undefined
  if (diff) {
    try {
      await applyDiff(repoRoot, diff, exclude)
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? (error as Error).message
      await git(repoRoot, ['reset', '--quiet', '--hard'])
      await git(
        repoRoot,
        startBranch ? ['switch', '--quiet', startBranch] : ['switch', '--quiet', '--detach', startRef],
      )
      await git(repoRoot, ['branch', '--quiet', '-D', branch])
      const paths = failedPaths(stderr)
      return logAndThrowError(
        [
          `The agent's changes do not apply${baseFound ? '' : ' (the commit the run started from is not in this repository)'}.`,
          paths.length > 0 ? `Conflicting files: ${paths.join(', ')}` : stderr,
          paths.length > 0 ? `Skip files with --exclude, for example: --exclude ${paths[0]}` : '',
          baseFound
            ? ''
            : `Or pull into a checkout that has that commit, for example a fresh \`netlify clone ${siteInfo.name}\`.`,
        ]
          .filter(Boolean)
          .join('\n'),
      )
    }
    if (options.commit !== false) {
      try {
        await git(repoRoot, [
          'commit',
          '--quiet',
          '--message',
          runner.title ?? `Agent run ${id}`,
          '--message',
          `Agent-Run: ${id}`,
        ])
        committed = true
      } catch (error) {
        commitError = ((error as { stderr?: string }).stderr ?? (error as Error).message).trim()
      }
    }
  }

  const dashboardUrl = `https://app.netlify.com/projects/${siteInfo.name}/agent-runs/${id}`
  const path = handoffPath(repoRoot, id)
  await writeHandoff(path, renderHandoff({ runner, sessions, dashboardUrl, branch, baseSha: base }))
  const handoffIgnored = await gitSucceeds(repoRoot, ['check-ignore', '--quiet', path])
  const files = diff
    ? (await git(repoRoot, ['diff', '--name-only', base, ...(committed ? ['HEAD'] : ['--cached'])]))
        .split('\n')
        .filter(Boolean)
    : []

  const result = {
    run_id: id,
    branch,
    base_sha: base,
    base_found: baseFound,
    committed,
    commit_error: commitError ?? null,
    files_changed: files,
    handoff_path: relative(cwd, path),
  }

  if (options.json) {
    logJson(result)
    return result
  }

  if (commitError) {
    warn(`The changes are staged on ${branch} but could not be committed: ${commitError}`)
  }
  if (!baseFound) {
    warn(
      `The commit this run started from${runner.sha ? ` (${runner.sha.slice(0, 12)})` : ''} is not in this repository, so the changes were applied on top of ${startRef}.`,
    )
  }
  log(`${chalk.green('✓')} Pulled agent run ${chalk.cyan(id)} into branch ${chalk.cyan(branch)}`)
  log(
    files.length > 0
      ? `  ${files.length.toString()} file(s) ${committed ? 'committed' : 'staged'}: ${files.join(', ')}`
      : '  The run made no file changes.',
  )
  log(`  History for your local agent: ${chalk.cyan(result.handoff_path)}`)
  if (!handoffIgnored) {
    warn(`${result.handoff_path} is not git-ignored. Add .netlify to .gitignore so it isn't committed.`)
  }
  log('')
  log(chalk.bold('Next:'))
  log(`  Tell your agent: ${chalk.dim(`"Read ${result.handoff_path} first, then continue this work."`)}`)
  log(`  Merge it:        ${chalk.cyan(`git switch ${startRef} && git merge ${branch}`)}`)
  return result
}

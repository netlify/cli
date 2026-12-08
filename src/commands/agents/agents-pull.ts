import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { OptionValues } from 'commander'

import { chalk, log, logAndThrowError, logJson, warn } from '../../utils/command-helpers.js'
import execa from '../../utils/execa.js'
import type BaseCommand from '../base-command.js'
import { createRunsClient } from './runs.js'
import type { AgentRunner } from './types.js'

interface AgentPullOptions extends OptionValues {
  branch?: string
  session?: string
  exclude?: string[]
  commit?: boolean
  json?: boolean
}

// Variables like these, set by a git hook or a wrapper, would point every command at another repository.
const REPOSITORY_LOCATION_VARIABLES = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
])

const gitEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPOSITORY_LOCATION_VARIABLES.has(name)))

const runGit = (cwd: string, args: string[]) => execa('git', args, { cwd, env: gitEnv(), extendEnv: false })

const git = async (cwd: string, args: string[]) => (await runGit(cwd, args)).stdout.trim()

const gitSucceeds = async (cwd: string, args: string[]) => {
  try {
    await runGit(cwd, args)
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

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  )

// `git switch` silently replaces ignored files, such as a local `.env`, that the target commit tracks.
const filesTheSwitchWouldReplace = async (repoRoot: string, base: string) => {
  const added = (await git(repoRoot, ['diff', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', base]))
    .split('\n')
    .filter(Boolean)
  const present = await Promise.all(added.map((path) => exists(join(repoRoot, path))))
  return added.filter((_, index) => present[index])
}

const applyDiff = async (repoRoot: string, diff: string, exclude: string[]) => {
  const dir = await mkdtemp(join(tmpdir(), 'netlify-agent-run-'))
  const patchFile = join(dir, 'changes.diff')
  try {
    await writeFile(patchFile, diff.endsWith('\n') ? diff : `${diff}\n`)
    await runGit(repoRoot, [
      'apply',
      '--3way',
      '--whitespace=nowarn',
      ...exclude.map((pattern) => `--exclude=${pattern}`),
      patchFile,
    ])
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
  let startSha: string | undefined
  let diff: string
  try {
    runner = await runs.getRun(id)
    startSha = runner.sha
    if (options.session) {
      const session = (await runs.listSessions(id)).find(({ id: sessionId }) => sessionId === options.session)
      if (!session) {
        return logAndThrowError(`Session ${options.session} is not part of agent run ${id}`)
      }
      // The run's commit moves on git sync and merges; the session's diff is against the commit it started from.
      startSha = session.base_sha ?? runner.sha
      diff = await runs.getSessionDiff(id, options.session, 'cumulative')
    } else {
      diff = await runs.getRunDiff(id)
    }
  } catch (error) {
    return logAndThrowError(`Failed to read the agent run: ${(error as Error).message}`)
  }

  const branch = options.branch ?? `agents/${id}`
  if (await gitSucceeds(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) {
    return logAndThrowError(`Branch ${branch} already exists. Pick another name with --branch.`)
  }

  const startBranch = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')
  const startRef = startBranch || (await git(repoRoot, ['rev-parse', 'HEAD']))
  const { base, found: baseFound } = await resolveBase(repoRoot, startSha)
  const exclude = options.exclude ?? []

  const replaced = await filesTheSwitchWouldReplace(repoRoot, base)
  if (replaced.length > 0) {
    return logAndThrowError(
      `The commit this run started from tracks files you have locally but are not in git: ${replaced.join(', ')}. Move them aside, then pull again.`,
    )
  }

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
      `The commit this run started from${startSha ? ` (${startSha.slice(0, 12)})` : ''} is not in this repository, so the changes were applied on top of ${startRef}.`,
    )
  }
  log(`${chalk.green('✓')} Pulled agent run ${chalk.cyan(id)} into branch ${chalk.cyan(branch)}`)
  log(
    files.length > 0
      ? `  ${files.length.toString()} file(s) ${committed ? 'committed' : 'staged'}: ${files.join(', ')}`
      : '  The run made no file changes.',
  )
  log('')
  log(chalk.bold('Next:'))
  log(`  What the agent did: ${chalk.cyan(`netlify agents:logs ${id}`)}`)
  log(
    startBranch
      ? `  Merge it:           ${chalk.cyan(`git switch ${startBranch} && git merge ${branch}`)}`
      : `  Merge it:           ${chalk.cyan(`git merge ${branch}`)} from the branch you want it on`,
  )
  return result
}

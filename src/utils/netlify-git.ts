import type { NetlifyAPI } from '@netlify/api'

const DEFAULT_NETLIFY_GIT_HOST = 'git.netlify.com'

const DEFAULT_NETLIFY_GIT_SERVICE_HOST = 'hgit.services-prod.nsvcs.net'

// Both overridable so a non-production API (e.g. staging) can be paired with its own Git hosts.
export const getNetlifyGitHost = (): string => process.env.NETLIFY_GIT_HOST ?? DEFAULT_NETLIFY_GIT_HOST

const getNetlifyGitServiceHost = (): string => process.env.NETLIFY_GIT_SERVICE_HOST ?? DEFAULT_NETLIFY_GIT_SERVICE_HOST

export const isNetlifyGitUrl = (repoUrl: string): boolean => {
  try {
    const { host } = new URL(repoUrl)
    return host === getNetlifyGitHost() || host === getNetlifyGitServiceHost()
  } catch {
    return false
  }
}

// A site's `repo_url` can point at the internal service host, so callers outside Netlify
// address the repository through the public host by account and site slug instead.
export const getNetlifyGitRepoUrl = ({ accountSlug, siteName }: { accountSlug: string; siteName: string }): string =>
  `https://${getNetlifyGitHost()}/${accountSlug}/${siteName}.git`

// Reduces `https://host/owner/repo.git`, `ssh://git@host/owner/repo` and `git@host:owner/repo.git` to
// `host/owner/repo`, ignoring credentials, case and a trailing `.git`. Local paths have no host.
const getRepositoryKey = (repoUrl: string): string | undefined => {
  const parse = (): { host: string; path: string } | undefined => {
    if (repoUrl.startsWith('/')) {
      return { host: '', path: repoUrl }
    }
    const scpLike = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/.exec(repoUrl)
    if (scpLike) {
      return { host: scpLike[1], path: scpLike[2] }
    }
    try {
      const { hostname, pathname } = new URL(repoUrl)
      return { host: hostname, path: pathname }
    } catch {
      return undefined
    }
  }
  const parsed = parse()
  const path = parsed?.path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return parsed && path ? `${parsed.host}/${path}`.toLowerCase() : undefined
}

export const isSameRepository = (a: string, b: string): boolean => {
  const keyA = getRepositoryKey(a)
  return keyA !== undefined && keyA === getRepositoryKey(b)
}

// Passed through git's environment-based config (`GIT_CONFIG_COUNT` and `GIT_CONFIG_KEY_<n>`/`VALUE_<n>`
// pairs, git 2.31+) rather than `-c` so the token never appears in process arguments, and scoped to the
// Netlify Git host so other remotes never receive it. Setting the count also ignores any
// `GIT_CONFIG_*` entries from the user's own environment.
// https://git-scm.com/docs/git#Documentation/git.txt-GITCONFIGCOUNT
// https://git-scm.com/docs/git-config#Documentation/git-config.txt-httpextraHeader
// `GIT_TERMINAL_PROMPT=0` makes git fail on bad credentials instead of prompting for them.
// https://git-scm.com/docs/git#Documentation/git.txt-GITTERMINALPROMPT
export const getNetlifyGitAuthEnv = (token: string): Record<string, string> => ({
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: `http.https://${getNetlifyGitHost()}/.extraHeader`,
  GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  GIT_TERMINAL_PROMPT: '0',
})

// What the backend names the branch of a repository it creates.
export const DEFAULT_PRODUCTION_BRANCH = 'main'

/** Sets up Netlify Git for a project that has no repository, and returns its production branch. */
export const linkNetlifyGit = async (api: NetlifyAPI, siteId: string): Promise<string> => {
  try {
    const site = await api.updateSite({ siteId, body: { repo: { provider: 'netlify-git' } } })
    return site.build_settings?.repo_branch ?? DEFAULT_PRODUCTION_BRANCH
  } catch (error) {
    const { json, message } = error as { json?: { message?: string; error?: string }; message: string }
    throw new Error(
      `Couldn't set up Netlify Git for this project: ${json?.message ?? json?.error ?? message}. Connect a git repository in the project's build settings instead.`,
    )
  }
}

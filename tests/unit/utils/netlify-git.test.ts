import { describe, expect, test, vi } from 'vitest'

import { getNetlifyGitRepoUrl, isNetlifyGitUrl, isSameRepository } from '../../../src/utils/netlify-git.js'

describe('isNetlifyGitUrl', () => {
  test.each([
    ['https://git.netlify.com/team/site.git', true],
    ['https://hgit.services-prod.nsvcs.net/abc123', true],
    ['https://github.com/team/site.git', false],
    ['https://git.netlify.com.evil.example/team/site.git', false],
    ['git@github.com:team/site.git', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isNetlifyGitUrl(url)).toBe(expected)
  })
})

describe('isSameRepository', () => {
  test.each([
    ['https://github.com/team/site.git', 'https://github.com/team/site', true],
    ['git@github.com:team/site.git', 'https://github.com/Team/Site', true],
    ['ssh://git@github.com/team/site.git', 'https://x-access-token:t@github.com/team/site/', true],
    ['/srv/repos/site.git', 'file:///srv/repos/site', true],
    ['https://github.com/team/site', 'https://github.com/team/other', false],
    ['https://github.com/team/site', 'https://gitlab.com/team/site', false],
    ['https://github.com/team/site', 'https://github.com/other/team/site', false],
    ['not a url', 'not a url', false],
  ])('%s and %s → %s', (a, b, expected) => {
    expect(isSameRepository(a, b)).toBe(expected)
  })
})

test('getNetlifyGitRepoUrl addresses the repository by team and project', () => {
  expect(getNetlifyGitRepoUrl({ accountSlug: 'team', siteName: 'site' })).toBe('https://git.netlify.com/team/site.git')
})

test('uses NETLIFY_GIT_HOST for repository URLs and recognition', () => {
  vi.stubEnv('NETLIFY_GIT_HOST', 'git.staging.example')
  vi.stubEnv('NETLIFY_GIT_SERVICE_HOST', 'hgit.services-stag.nsvcs.net')
  try {
    expect(getNetlifyGitRepoUrl({ accountSlug: 'team', siteName: 'site' })).toBe(
      'https://git.staging.example/team/site.git',
    )
    expect(isNetlifyGitUrl('https://git.staging.example/team/site.git')).toBe(true)
    expect(isNetlifyGitUrl('https://hgit.services-stag.nsvcs.net/team/site.git')).toBe(true)
    expect(isNetlifyGitUrl('https://hgit.services-prod.nsvcs.net/team/site.git')).toBe(false)
  } finally {
    vi.unstubAllEnvs()
  }
})

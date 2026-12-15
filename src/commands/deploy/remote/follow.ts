import type { NetlifyAPI } from '@netlify/api'
import pWaitFor, { TimeoutError } from 'p-wait-for'

import { streamDeploy } from '../../logs/sources/deploy.js'
import { DEPLOY_POLL } from '../../../utils/deploy/constants.js'
import { waitForDeploy } from '../../../utils/deploy/util.js'

// FIXME(@netlify/api): the `listSiteBuilds` response type makes `id` and `deploy_id` optional
export type Build = Awaited<ReturnType<NetlifyAPI['listSiteBuilds']>>[number] & { id: string; deploy_id: string }

export const listBuildsForCommit = async (api: NetlifyAPI, siteId: string, sha: string): Promise<Build[]> =>
  (await api.listSiteBuilds({ siteId, sha, per_page: 20 })) as Build[]

/** Resolves with the first build of `sha` not in `knownBuildIds`, or `undefined` if none starts in time. */
export const waitForBuildForCommit = async (
  api: NetlifyAPI,
  {
    siteId,
    sha,
    knownBuildIds,
    timeoutMs,
  }: { siteId: string; sha: string; knownBuildIds: ReadonlySet<string>; timeoutMs: number },
): Promise<Build | undefined> => {
  try {
    return await pWaitFor(
      async () => {
        const build = (await listBuildsForCommit(api, siteId, sha)).find(({ id }) => !knownBuildIds.has(id))
        return build !== undefined && pWaitFor.resolveWith(build)
      },
      { interval: DEPLOY_POLL, timeout: timeoutMs },
    )
  } catch (error) {
    if (error instanceof TimeoutError) {
      return undefined
    }
    throw error
  }
}

// The log stream is best-effort; the deploy's state decides success.
export const followDeploy = async (
  api: NetlifyAPI,
  {
    siteId,
    deployId,
    timeoutMs,
    onLogLine,
  }: { siteId: string; deployId: string; timeoutMs: number; onLogLine?: (line: string) => void },
) => {
  const stopStreaming = onLogLine
    ? streamDeploy(
        siteId,
        deployId,
        api.accessToken,
        (entry) => {
          onLogLine(entry.message)
        },
        () => undefined,
      )
    : undefined
  try {
    return await waitForDeploy(api, deployId, siteId, timeoutMs)
  } finally {
    stopStreaming?.()
  }
}

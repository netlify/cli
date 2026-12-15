import type { Agent } from 'node:http'

import fetch, { type Response } from 'node-fetch'

import type { NetlifyOptions } from '../types.js'
import { STOPPED_SESSION_STATES } from './constants.js'
import type {
  AgentRunner,
  AgentRunnerInteraction,
  AgentRunnerQuestion,
  AgentRunnerSession,
  AgentRunnerSessionStep,
  StepsCursor,
} from './types.js'

const DIFF_PAGE_SIZE = 100
const FOLLOW_INTERVAL_MS = 2000

export class AgentRunNotFoundError extends Error {
  constructor(id: string) {
    super(`Agent run not found: ${id}`)
    this.name = 'AgentRunNotFoundError'
  }
}

export interface PendingInteraction {
  refId: string
  session: AgentRunnerSession
  interaction: AgentRunnerInteraction
  questions: AgentRunnerQuestion[]
}

const statusOf = (error: unknown): number | undefined => (error as { status?: number } | undefined)?.status

const nextPageExists = (response: Response, page: number): boolean => {
  if (/<[^>]+>;\s*rel="next"/.test(response.headers.get('Link') ?? '')) return true
  const total = Number.parseInt(response.headers.get('Total') ?? '', 10)
  return Number.isFinite(total) && page * DIFF_PAGE_SIZE < total
}

export const isStopped = (session: Pick<AgentRunnerSession, 'state'>) => STOPPED_SESSION_STATES.includes(session.state)

// Right after an answer is sent the session can still read `await_input` for a moment.
const isResumingFrom = (session: AgentRunnerSession, answeredRefId: string | undefined) => {
  if (answeredRefId === undefined || session.state !== 'await_input') return false
  const pending = findPendingInteraction(session)
  return pending === undefined || pending.refId === answeredRefId
}

export const createRunsClient = ({ api, apiOpts }: Pick<NetlifyOptions, 'api' | 'apiOpts'>) => {
  // The proxy agent is set at runtime but missing from the options type.
  const { agent } = apiOpts as { agent?: Agent }

  const fetchRaw = async (path: string): Promise<Response> => {
    const response = await fetch(`${api.basePath}${path}`, {
      agent,
      headers: { Authorization: `Bearer ${api.accessToken ?? ''}`, 'User-Agent': apiOpts.userAgent },
    })
    if (!response.ok && response.status !== 404) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string }
      throw Object.assign(
        new Error(body.error ?? body.message ?? `HTTP ${response.status.toString()}: ${response.statusText}`),
        { status: response.status },
      )
    }
    return response
  }

  const getRun = async (id: string): Promise<AgentRunner> => {
    try {
      return (await api.getAgentRunner({ agent_runner_id: id })) as unknown as AgentRunner
    } catch (error) {
      if (statusOf(error) === 404) throw new AgentRunNotFoundError(id)
      throw error
    }
  }

  // The list endpoint omits `steps`, so sessions are always read one by one when the log is needed.
  const getSession = async (id: string, sessionId: string): Promise<AgentRunnerSession> =>
    (await api.getAgentRunnerSession({
      agent_runner_id: id,
      agent_runner_session_id: sessionId,
    })) as unknown as AgentRunnerSession

  // The OpenAPI client drops the cursor parameters, so later polls go through fetch.
  const getSessionAfter = async (id: string, sessionId: string, cursor?: StepsCursor): Promise<AgentRunnerSession> => {
    if (!cursor) return getSession(id, sessionId)
    const query = new URLSearchParams({
      after_step_index: cursor.after_step_index.toString(),
      after_step_digest: cursor.after_step_digest,
    })
    const response = await fetchRaw(`/agent_runners/${id}/sessions/${sessionId}?${query.toString()}`)
    if (response.status === 404) {
      throw Object.assign(new Error(`Agent run session not found: ${sessionId}`), { status: 404 })
    }
    return (await response.json()) as AgentRunnerSession
  }

  const getLatestSession = async (id: string): Promise<AgentRunnerSession | undefined> => {
    const sessions = (await api.listAgentRunnerSessions({
      agent_runner_id: id,
      order_by: 'desc',
      per_page: 1,
    })) as unknown as AgentRunnerSession[]
    return sessions.length > 0 ? getSession(id, sessions[0].id) : undefined
  }

  const resolveSession = async (id: string, sessionId?: string): Promise<AgentRunnerSession> => {
    await getRun(id)
    if (sessionId) return getSession(id, sessionId)
    const latest = await getLatestSession(id)
    if (!latest) throw new Error(`Agent run ${id} has no sessions yet`)
    return latest
  }

  const getRunDiff = async (id: string): Promise<string> => {
    let diff = ''
    for (let page = 1; ; page++) {
      const response = await fetchRaw(
        `/agent_runners/${id}/diff?page=${page.toString()}&per_page=${DIFF_PAGE_SIZE.toString()}`,
      )
      if (response.status === 404) {
        if (page === 1) await getRun(id)
        return diff
      }
      diff += await response.text()
      if (!nextPageExists(response, page)) return diff
    }
  }

  // Not in the public OpenAPI spec yet.
  const getSessionDiff = async (id: string, sessionId: string, kind: 'result' | 'cumulative'): Promise<string> => {
    const response = await fetchRaw(`/agent_runners/${id}/sessions/${sessionId}/diff/${kind}`)
    if (response.status === 404) {
      await getSession(id, sessionId)
      return ''
    }
    return response.text()
  }

  // Not in the public OpenAPI spec yet.
  const getNativeSessionUrl = async (id: string, sessionId: string): Promise<string | undefined> => {
    const response = await fetchRaw(`/agent_runners/${id}/sessions/${sessionId}/native_session`)
    if (response.status === 404) return undefined
    return ((await response.json()) as { download_url: string }).download_url
  }

  const download = async (url: string): Promise<Buffer> => {
    const response = await fetch(url, { agent })
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status.toString()}`)
    return Buffer.from(await response.arrayBuffer())
  }

  const followSession = async (
    id: string,
    sessionId: string,
    onSteps: (steps: AgentRunnerSessionStep[], session: AgentRunnerSession, startIndex: number) => void,
    {
      intervalMs = FOLLOW_INTERVAL_MS,
      printed = 0,
      answeredRefId,
    }: { intervalMs?: number; printed?: number; answeredRefId?: string } = {},
  ): Promise<AgentRunnerSession> => {
    let seen = printed
    let cursor: StepsCursor | undefined
    for (;;) {
      const session = await getSessionAfter(id, sessionId, cursor)
      const steps = session.steps ?? []
      const start = session.steps_start_index ?? 0
      if (session.steps_reset || start + steps.length < seen) seen = start
      const fresh = steps.slice(Math.max(seen - start, 0))
      if (fresh.length > 0) {
        onSteps(fresh, session, Math.max(seen, start))
        seen = start + steps.length
      }
      cursor = session.steps_cursor ?? cursor
      if (isStopped(session) && !isResumingFrom(session, answeredRefId)) return session
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  return {
    getRun,
    getSession,
    getLatestSession,
    resolveSession,
    getRunDiff,
    getSessionDiff,
    getNativeSessionUrl,
    download,
    followSession,
  }
}

export type RunsClient = ReturnType<typeof createRunsClient>

const toQuestions = (payload: unknown): AgentRunnerQuestion[] =>
  Array.isArray(payload)
    ? payload.filter(
        (entry): entry is AgentRunnerQuestion => typeof (entry as AgentRunnerQuestion).question === 'string',
      )
    : []

export const findPendingInteraction = (session: AgentRunnerSession): PendingInteraction | undefined => {
  const entry = Object.entries(session.interactions ?? {}).find(([, interaction]) => interaction.status === 'pending')
  if (!entry) return undefined
  const [refId, interaction] = entry
  return {
    refId,
    session,
    interaction,
    questions: interaction.type === 'question' ? toQuestions(interaction.payload) : [],
  }
}

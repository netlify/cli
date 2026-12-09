import { appendFileSync } from 'node:fs'

import { methods } from '@netlify/api'

export type ApiCallStatus = 'success' | 'error'

const knownOperations = new Set((methods as { operationId: string }[]).map(({ operationId }) => operationId))

const toLoggedOperation = (apiMethodName: string): string =>
  knownOperations.has(apiMethodName) ? apiMethodName : 'unknown'

export const recordAgentRunnerApiCall = (apiMethodName: string, status: ApiCallStatus): void => {
  const logPath = process.env.NETLIFY_AGENT_RUNNER_CLI_LOG
  if (!logPath) {
    return
  }

  try {
    appendFileSync(logPath, `${JSON.stringify({ operation: toLoggedOperation(apiMethodName), status })}\n`)
  } catch {
    // A failed write must never fail the API call it describes.
  }
}

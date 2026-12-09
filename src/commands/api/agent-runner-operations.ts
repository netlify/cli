import type { Agent } from 'node:http'

import fetch from 'node-fetch'

import type BaseCommand from '../base-command.js'

interface ApiMethodParameter {
  required?: boolean
}

export interface ListedApiMethod {
  operationId: string
  parameters: {
    path?: Record<string, ApiMethodParameter>
    query?: Record<string, ApiMethodParameter>
    body?: Record<string, ApiMethodParameter>
  }
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const isOperationsListEnabled = () => {
  const flag = process.env.NETLIFY_FF_AGENT_RUNNER_API_OPERATIONS_LIST
  return Boolean(process.env.NETLIFY_AGENT_RUNNER_SESSION_ID) && (flag === '1' || flag === 'true')
}

export const fetchAgentRunnerOperationIds = async (command: BaseCommand): Promise<Set<string> | undefined> => {
  if (!isOperationsListEnabled()) return

  const { api, apiOpts } = command.netlify
  // The proxy agent is set at runtime but missing from the options type.
  const { agent } = apiOpts as { agent?: Agent }
  try {
    const response = await fetch(`${api.basePath}/permissions/operations`, {
      agent,
      headers: { Authorization: `Bearer ${api.accessToken ?? ''}`, 'User-Agent': apiOpts.userAgent },
    })
    if (!response.ok) return
    const { operations } = (await response.json()) as { operations?: unknown }
    return isStringArray(operations) ? new Set(operations) : undefined
  } catch {
    return
  }
}

const markRequired = ([name, parameter]: [string, ApiMethodParameter]) => (parameter.required ? `${name}*` : name)

export const formatDataKeys = ({ parameters }: ListedApiMethod): string => {
  const keys = [...Object.entries(parameters.path ?? {}), ...Object.entries(parameters.query ?? {})].map(markRequired)
  const bodyParameters = Object.values(parameters.body ?? {})
  if (bodyParameters.length !== 0) {
    keys.push(bodyParameters.some((parameter) => parameter.required) ? 'body*' : 'body')
  }
  return keys.join(', ')
}

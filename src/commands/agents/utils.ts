import { AVAILABLE_AGENTS, DEPRECATED_AGENT_ALIASES, STATUS_COLORS } from './constants.js'
import { chalk, warn } from '../../utils/command-helpers.js'

export const truncateText = (text: string, maxLength: number): string => {
  if (text.length <= maxLength) return text
  return text.substring(0, maxLength - 3) + '...'
}

export const formatDate = (dateString: string): string => {
  const date = new Date(dateString)
  return date.toLocaleString()
}

export const formatDuration = (startTime: string, endTime?: string): string => {
  const start = new Date(startTime)
  const end = endTime ? new Date(endTime) : new Date()
  const duration = end.getTime() - start.getTime()

  const hours = Math.floor(duration / 3600000)
  const minutes = Math.floor((duration % 3600000) / 60000)
  const seconds = Math.floor((duration % 60000) / 1000)

  if (hours > 0) {
    return `${hours.toString()}h ${minutes.toString()}m ${seconds.toString()}s`
  }
  if (minutes > 0) {
    return `${minutes.toString()}m ${seconds.toString()}s`
  }
  return `${seconds.toString()}s`
}

export const formatStatus = (status: string): string => {
  const colorFn = status in STATUS_COLORS ? STATUS_COLORS[status as keyof typeof STATUS_COLORS] : chalk.white
  return colorFn(status.toUpperCase())
}

export const validatePrompt = (input: string): boolean | string => {
  if (!input || input.trim().length === 0) {
    return 'Please provide a prompt for the agent'
  }
  if (input.trim().length < 5) {
    return 'Please provide a more detailed prompt (at least 5 characters)'
  }
  return true
}

export const resolveAgentAlias = (agent: string): string => {
  if (!Object.hasOwn(DEPRECATED_AGENT_ALIASES, agent)) {
    return agent
  }
  const replacement = DEPRECATED_AGENT_ALIASES[agent]
  warn(`The "${agent}" agent is deprecated, using "${replacement}" instead.`)
  return replacement
}

export const validateAgent = (agent: string): boolean | string => {
  const validAgents: readonly string[] = AVAILABLE_AGENTS.map((a) => a.value)
  if (!validAgents.includes(agent)) {
    return `Invalid agent. Available agents: ${validAgents.join(', ')}`
  }
  return true
}

export const getAgentName = (agent: string): string => {
  const entry = AVAILABLE_AGENTS.find((a) => a.value === agent)
  return entry ? entry.name : agent
}

interface FailedResponse {
  json(): Promise<unknown>
  status: number
  statusText: string
}

export const getResponseErrorMessage = async (response: FailedResponse): Promise<string> => {
  const body = await response.json().catch(() => undefined)
  if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
    return body.error
  }
  return `HTTP ${response.status.toString()}: ${response.statusText}`
}

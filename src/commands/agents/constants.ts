import { chalk } from '../../utils/command-helpers.js'

/**
 * Available agent types for task creation
 */
export const AVAILABLE_AGENTS = [
  { name: 'Claude', value: 'claude' },
  { name: 'Codex', value: 'codex' },
  { name: 'Antigravity', value: 'antigravity' },
  { name: 'OpenCode', value: 'opencode' },
] as const

/**
 * Agent names that are still accepted and mapped to their replacement
 */
export const DEPRECATED_AGENT_ALIASES: Record<string, AvailableAgent> = {
  gemini: 'antigravity',
}

/**
 * Valid agent task states
 */
export const AGENT_STATES = ['new', 'running', 'done', 'error', 'cancelled', 'archived'] as const

/**
 * Valid agent session states
 */
export const SESSION_STATES = ['new', 'running', 'await_input', 'interrupted', 'done', 'error', 'cancelled'] as const

/**
 * Session states in which the agent is not working and will not continue on its own
 */
export const STOPPED_SESSION_STATES: readonly SessionState[] = [
  'await_input',
  'interrupted',
  'done',
  'error',
  'cancelled',
]

/**
 * Color mapping for agent task status display
 */
export const STATUS_COLORS = {
  new: chalk.blue,
  running: chalk.yellow,
  await_input: chalk.magenta,
  interrupted: chalk.gray,
  done: chalk.green,
  error: chalk.red,
  cancelled: chalk.gray,
  archived: chalk.dim,
} as const

/**
 * Type definitions extracted from constants
 */
export type AgentState = (typeof AGENT_STATES)[number]
export type SessionState = (typeof SESSION_STATES)[number]
export type AvailableAgent = (typeof AVAILABLE_AGENTS)[number]['value']

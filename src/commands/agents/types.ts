import type { AgentState, SessionState, AvailableAgent } from './constants.js'

export interface AgentConfig {
  agent?: AvailableAgent
  model?: string
  [key: string]: unknown
}

export interface AgentRunner {
  id: string
  site_id?: string
  parent_agent_runner_id?: string
  state?: AgentState
  created_at: string
  updated_at: string
  done_at?: string
  title?: string
  branch?: string
  result_branch?: string
  pr_branch?: string
  pr_url?: string
  sha?: string
  current_task?: string
  has_result_diff?: boolean
  latest_session_state?: SessionState
  latest_session_deploy_id?: string
  latest_session_deploy_url?: string
  user?: {
    id: string
    full_name?: string
  }
}

export interface AgentRunnerSessionStep {
  title?: string
  message?: string
  category?: string
  type?: string
}

export interface AgentRunnerQuestion {
  question: string
  header?: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
}

export type AgentRunnerInteractionType = 'question' | 'authorization' | 'setup_request'

export interface AgentRunnerInteraction {
  type: AgentRunnerInteractionType
  status: 'pending' | 'answered' | 'skipped' | 'dismissed'
  payload?: unknown
  response?: (string | string[] | null)[]
  instruction?: string
}

export interface StepsCursor {
  after_step_index: number
  after_step_digest: string
}

export interface AgentRunnerSession {
  id: string
  agent_runner_id: string
  dev_server_id?: string
  state: SessionState
  created_at: string
  updated_at: string
  done_at?: string
  title?: string
  prompt: string
  mode?: string
  agent_config?: AgentConfig
  result?: string
  result_diff?: string
  duration?: number
  deploy_url?: string
  steps?: AgentRunnerSessionStep[]
  steps_count?: number
  steps_start_index?: number
  steps_reset?: boolean
  steps_cursor?: StepsCursor | null
  base_sha?: string
  interactions?: Record<string, AgentRunnerInteraction>
  interrupt_reason?: string | null
  credit_limit_exceeded?: boolean
  usage?: {
    total_credits_cost?: number
  }
}

export interface APIError {
  status: number
  message: string
  error?: string
}

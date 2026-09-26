// This type lives in a separate file to prevent import cycles.

import type { BaseOptionValues } from '../base-command.js'

export type AgentsOptionValues = BaseOptionValues

export type AgentsCreateOptionValues = BaseOptionValues & {
  agent?: string
  branch?: string
  json?: boolean
  model?: string
  project?: string
  prompt?: string
}

export type AgentsListOptionValues = BaseOptionValues & {
  json?: boolean
  project?: string
  status?: string
}

export type AgentsShowOptionValues = BaseOptionValues & {
  json?: boolean
  project?: string
}

export type AgentsStopOptionValues = BaseOptionValues & {
  json?: boolean
  project?: string
}

export type AgentsLogsOptionValues = BaseOptionValues & {
  follow?: boolean
  full?: boolean
  json?: boolean
  project?: string
  session?: string
}

export type AgentsAnswerOptionValues = BaseOptionValues & {
  instruction?: string
  json?: boolean
  project?: string
  session?: string
  skip?: boolean
  wait?: boolean
}

export type AgentsFollowUpOptionValues = BaseOptionValues & {
  agent?: string
  ask?: boolean
  full?: boolean
  json?: boolean
  model?: string
  project?: string
  prompt?: string
  wait?: boolean
}

export type AgentsDiffOptionValues = BaseOptionValues & {
  json?: boolean
  project?: string
  session?: string
}

export type AgentsResumeOptionValues = BaseOptionValues & {
  force?: boolean
  json?: boolean
  output?: string
  project?: string
  session?: string
  stdout?: boolean
}

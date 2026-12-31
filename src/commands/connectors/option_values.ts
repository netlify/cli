// This type lives in a separate file to prevent import cycles.

import type { BaseOptionValues } from '../base-command.js'
import type { Surface } from './types.js'

export type ConnectorsOptionValues = BaseOptionValues

export type ConnectorsListOptionValues = BaseOptionValues & {
  json?: boolean
  project?: string
}

export type ConnectorsConnectOptionValues = BaseOptionValues & {
  check?: boolean
  json?: boolean
  project?: string
  surface?: Surface
}

export type ConnectorsDisconnectOptionValues = BaseOptionValues & {
  force?: boolean
  json?: boolean
  project?: string
  surface?: Surface
}

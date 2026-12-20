export type Surface = 'agent' | 'runtime'

export type ConnectionStatus = 'connected' | 'needs_reconnecting' | 'not_connected'

export interface ApiConnectionState {
  connected?: boolean
  needs_reconsent?: boolean
  connected_at?: string | null
  external_label?: string | null
}

export interface ApiSiteConnection extends ApiConnectionState {
  service: string
  name?: string | null
  surfaces?: (ApiConnectionState & { name: Surface })[]
}

export interface ApiUserConnection {
  connection_id: string
  service: string
  name?: string | null
  external_label?: string | null
  connected_at?: string | null
  needs_reconsent?: boolean
  used_in?: { projects: { name: string }[]; hidden_count: number }[]
}

export interface SurfaceConnection {
  surface: Surface
  status: ConnectionStatus
  account: string | null
  connected_at: string | null
}

export interface ProjectConnector {
  service: string
  name: string
  surfaces: SurfaceConnection[]
}

export interface UserConnection {
  id: string
  service: string
  name: string
  status: ConnectionStatus
  account: string | null
  connected_at: string | null
  projects: string[]
  hidden_projects: number
}

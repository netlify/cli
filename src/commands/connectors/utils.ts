import type { Agent } from 'node:http'

import { select } from '@inquirer/prompts'
import fetch from 'node-fetch'

import { isInteractive } from '../../utils/scripted-commands.js'
import type BaseCommand from '../base-command.js'
import type {
  ApiConnectionState,
  ApiSiteConnection,
  ApiUserConnection,
  ConnectionStatus,
  ConnectWith,
  ProjectConnector,
  Surface,
  SurfaceConnection,
  UserConnection,
} from './types.js'

export const SURFACES: Surface[] = ['agent', 'runtime']

export const SURFACE_LABELS: Record<Surface, string> = {
  agent: 'Agent runs',
  runtime: 'Live app',
}

export const SURFACE_USERS: Record<Surface, string> = {
  agent: 'agent runs',
  runtime: 'the live app',
}

const SURFACE_HINTS: Record<Surface, string> = {
  agent: 'what the agent uses while it builds and tests the app',
  runtime: 'what the published app uses for every visitor',
}

export const STATUS_LABELS: Record<ConnectionStatus, string> = {
  connected: 'Connected',
  needs_reconnecting: 'Needs reconnecting',
  not_connected: 'Not connected',
}

const request = async (
  command: BaseCommand,
  path: string,
  method: 'GET' | 'DELETE',
  messages: Partial<Record<number, string>> = {},
) => {
  const { api, apiOpts } = command.netlify
  // The proxy agent is set at runtime but missing from the options type.
  const { agent } = apiOpts as { agent?: Agent }
  const response = await fetch(`${api.basePath}${path}`, {
    agent,
    method,
    headers: {
      Authorization: `Bearer ${api.accessToken ?? ''}`,
      'User-Agent': apiOpts.userAgent,
    },
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(
      messages[response.status] ??
        body.error ??
        body.message ??
        `HTTP ${response.status.toString()}: ${response.statusText}`,
    )
  }

  return response
}

const statusOf = ({ connected, needs_reconsent: needsReconsent }: ApiConnectionState): ConnectionStatus => {
  if (!connected) {
    return 'not_connected'
  }

  return needsReconsent ? 'needs_reconnecting' : 'connected'
}

const toSurfaceConnection = (surface: Surface, state: ApiConnectionState): SurfaceConnection => ({
  surface,
  status: statusOf(state),
  account: state.external_label ?? null,
  connected_at: state.connected_at ?? null,
})

const connectsWith = (state: ApiConnectionState | undefined, fields = false): ConnectWith => {
  if (fields) {
    return 'fields'
  }

  return state?.auth === 'token' ? 'key' : 'sign_in'
}

const toProjectConnector = (connection: ApiSiteConnection): ProjectConnector => {
  const named = (surface: Surface) => connection.surfaces?.find(({ name }) => name === surface)
  // A connection listed without surfaces carries the agent's state itself.
  const agent = named('agent') ?? connection
  const runtime = named('runtime')

  return {
    service: connection.service,
    name: connection.name ?? connection.service,
    surfaces: [toSurfaceConnection('agent', agent), ...(runtime ? [toSurfaceConnection('runtime', runtime)] : [])],
    connectsWith: {
      // The page asks for a form of credentials for agent runs only.
      agent: connectsWith(agent, connection.auth_style === 'fields'),
      runtime: connectsWith(runtime),
    },
  }
}

const toUserConnection = (connection: ApiUserConnection): UserConnection => {
  const usedIn = connection.used_in ?? []

  return {
    id: connection.connection_id,
    service: connection.service,
    name: connection.name ?? connection.service,
    status: connection.needs_reconsent ? 'needs_reconnecting' : 'connected',
    account: connection.external_label ?? null,
    connected_at: connection.connected_at ?? null,
    projects: usedIn.flatMap(({ projects }) => projects.map(({ name }) => name)),
    hidden_projects: usedIn.reduce((count, { hidden_count: hidden }) => count + hidden, 0),
  }
}

const webUI = () => process.env.NETLIFY_WEB_UI ?? 'https://app.netlify.com'

const connectorsUrl = (projectName: string) => `${webUI()}/projects/${projectName}/connections`

export const connectUrl = (projectName: string, connector: ProjectConnector, surface: Surface) => {
  const params = new URLSearchParams({ connector: connector.service, surface, source: 'cli' })

  return `${connectorsUrl(projectName)}?${params.toString()}`
}

const CONNECT_ACTIONS: Record<ConnectWith, (name: string) => string> = {
  sign_in: (name) => `sign in to ${name} and approve access`,
  key: (name) => `paste your ${name} API key`,
  fields: (name) => `enter your ${name} credentials`,
}

export const connectSteps = (
  { connectsWith: ways, name }: ProjectConnector,
  { status, surface }: SurfaceConnection,
) => {
  const action = CONNECT_ACTIONS[ways[surface]](name)
  // A connection that stopped working keeps its row, and the page opens that row, not the dialog.
  const steps =
    status === 'needs_reconnecting'
      ? `In ${name}'s row there, choose Reconnect ${name}, then ${action}.`
      : `In the dialog that opens there, ${action}.`

  return surface === 'runtime' ? `${steps} Only a team owner can connect the live app.` : steps
}

export const hasProject = (command: BaseCommand) => Boolean(command.netlify.site.id)

export const fetchProjectConnectors = async (command: BaseCommand): Promise<ProjectConnector[]> => {
  const response = await request(command, `/sites/${command.netlify.site.id ?? ''}/connections`, 'GET', {
    404: `Connectors aren't available for this project.`,
  })
  const { connections = [] } = (await response.json()) as { connections?: ApiSiteConnection[] }

  return connections.map(toProjectConnector)
}

export const fetchProjectConnector = async (command: BaseCommand, service: string): Promise<ProjectConnector> => {
  const connectors = await fetchProjectConnectors(command)
  const connector = connectors.find((candidate) => candidate.service.toLowerCase() === service.toLowerCase())
  if (!connector) {
    const { name } = command.netlify.siteInfo
    throw new Error(
      `No connector named "${service}" is available for ${name}. See the ones that are at ${connectorsUrl(name)}`,
    )
  }

  return connector
}

export const surfaceOf = (connector: ProjectConnector, surface: Surface) =>
  connector.surfaces.find((candidate) => candidate.surface === surface)

export const askSurface = async (
  connector: ProjectConnector,
  choices: SurfaceConnection[],
  message: string,
): Promise<SurfaceConnection | undefined> => {
  if (!isInteractive()) {
    const flags = choices.map(({ surface }) => `--surface ${surface}`).join(' or ')
    throw new Error(
      `${connector.name} serves ${choices.map(({ surface }) => SURFACE_USERS[surface]).join(' and ')}. Pass ${flags}.`,
    )
  }

  const surface = await select<Surface>({
    message,
    choices: choices.map((choice) => ({
      name: `${SURFACE_LABELS[choice.surface]}: ${SURFACE_HINTS[choice.surface]}`,
      value: choice.surface,
    })),
  })

  return choices.find((choice) => choice.surface === surface)
}

export const disconnectFromProject = async (command: BaseCommand, connector: ProjectConnector, surface: Surface) => {
  const service = encodeURIComponent(connector.service)
  const path = `/sites/${command.netlify.site.id ?? ''}/connections/${service}${
    surface === 'runtime' ? '/runtime' : ''
  }`

  await request(command, path, 'DELETE', {
    404: `${connector.name} is not connected.`,
    ...(surface === 'runtime' && { 403: 'Only team owners can change the connectors a live app uses.' }),
  })
}

export const fetchUserConnections = async (command: BaseCommand): Promise<UserConnection[]> => {
  const response = await request(command, '/user/connections', 'GET')
  const { connections = [] } = (await response.json()) as { connections?: ApiUserConnection[] }

  return connections.map(toUserConnection)
}

export const disconnectFromUser = async (command: BaseCommand, connection: UserConnection) => {
  await request(command, `/user/connections/${encodeURIComponent(connection.id)}`, 'DELETE', {
    404: `${connection.name} is not connected.`,
  })
}

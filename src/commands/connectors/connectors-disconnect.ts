import { chalk, log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import { confirmPrompt } from '../../utils/prompts/confirm-prompt.js'
import type BaseCommand from '../base-command.js'
import type { ConnectorsDisconnectOptionValues } from './option_values.js'
import type { ProjectConnector, Surface, SurfaceConnection, UserConnection } from './types.js'
import {
  askSurface,
  disconnectFromProject,
  disconnectFromUser,
  fetchProjectConnector,
  fetchUserConnections,
  hasProject,
  SURFACE_USERS,
} from './utils.js'

const PROJECT_WARNINGS: Record<Surface, (name: string, project: string) => string> = {
  agent: (name, project) => `your agent runs on ${project} will stop reaching ${name}.`,
  runtime: (name, project) => `the live app of ${project} will stop reaching ${name} for every visitor, right away.`,
}

const confirm = async (warning: string, question: string, { force }: ConnectorsDisconnectOptionValues) => {
  if (force) {
    return
  }
  log(`${chalk.redBright('Warning')}: ${warning}`)
  await confirmPrompt(question)
}

const surfaceToDisconnect = async (
  connector: ProjectConnector,
  requested?: Surface,
): Promise<SurfaceConnection | undefined> => {
  const connected = connector.surfaces.filter(({ status }) => status !== 'not_connected')
  if (requested) {
    return connected.find(({ surface }) => surface === requested)
  }

  return connected.length > 1
    ? askSurface(connector, connected, `What should stop using ${connector.name}?`)
    : connected[0]
}

const disconnectProject = async (service: string, options: ConnectorsDisconnectOptionValues, command: BaseCommand) => {
  const { name: project } = command.netlify.siteInfo
  const connector = await fetchProjectConnector(command, service)
  const target = await surfaceToDisconnect(connector, options.surface)
  if (!target) {
    const where = options.surface ? `${SURFACE_USERS[options.surface]} of ${project}` : project
    logJson({ service: connector.service, status: 'not_connected' })
    log(`${connector.name} is not connected to ${where}`)
    return
  }

  const { surface } = target
  await confirm(PROJECT_WARNINGS[surface](connector.name, project), `Disconnect ${connector.name}?`, options)
  await disconnectFromProject(command, connector, surface)

  logJson({ service: connector.service, surface, status: 'not_connected' })
  log(`${chalk.greenBright('Disconnected')}: ${connector.name} from ${SURFACE_USERS[surface]} of ${project}`)
}

const describe = ({ id, name, account }: UserConnection) => `${id} (${[name, account].filter(Boolean).join(', ')})`

const userConnectionNamed = async (command: BaseCommand, service: string): Promise<UserConnection> => {
  const connections = await fetchUserConnections(command)
  const byId = connections.find(({ id }) => id === service)
  if (byId) {
    return byId
  }

  const matches = connections.filter((connection) => connection.service.toLowerCase() === service.toLowerCase())
  if (matches.length === 0) {
    throw new Error(`You have no connection to "${service}". Run "netlify connectors:list" to see yours.`)
  }
  if (matches.length > 1) {
    const ids = matches.map((match) => `  ${describe(match)}`).join('\n')
    throw new Error(
      `You have ${matches.length.toString()} connections to ${
        matches[0].name
      }. Pass the ID of the one to remove:\n${ids}`,
    )
  }

  return matches[0]
}

const disconnectUser = async (service: string, options: ConnectorsDisconnectOptionValues, command: BaseCommand) => {
  if (options.surface === 'runtime') {
    throw new Error(`A live app's connectors belong to a project. Pass --project <project>.`)
  }

  const connection = await userConnectionNamed(command, service)
  const projects = connection.projects.length > 0 ? `: ${connection.projects.join(', ')}` : ''
  await confirm(
    `${describe(connection)} will be removed from every project that uses it${projects}.`,
    `Disconnect ${connection.name}?`,
    options,
  )
  await disconnectFromUser(command, connection)

  logJson({ id: connection.id, service: connection.service, status: 'not_connected' })
  log(`${chalk.greenBright('Disconnected')}: ${connection.name} from every project`)
}

export const connectorsDisconnect = async (
  service: string,
  options: ConnectorsDisconnectOptionValues,
  command: BaseCommand,
) => {
  await command.authenticate()

  try {
    await (hasProject(command) ? disconnectProject : disconnectUser)(service, options, command)
  } catch (error_) {
    return logAndThrowError(`Failed to disconnect ${service}: ${(error_ as Error).message}`)
  }
}

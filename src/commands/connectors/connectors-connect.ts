import pWaitFor from 'p-wait-for'

import { startSpinner, stopSpinner } from '../../lib/spinner.js'
import { chalk, log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import openBrowser from '../../utils/open-browser.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import { projectFlag } from '../agents/output.js'
import type BaseCommand from '../base-command.js'
import type { ConnectorsConnectOptionValues } from './option_values.js'
import type { ProjectConnector, Surface, SurfaceConnection } from './types.js'
import { connectSteps, connectUrl, fetchProjectConnector, hasProject, surfaceOf, SURFACE_USERS } from './utils.js'

const CONNECTED_INTERVAL = 2e3
// 5 minutes
const CONNECTED_TIMEOUT = 3e5

// Agent runs unless the live app is named: connecting that one reaches every visitor.
const surfaceToConnect = (connector: ProjectConnector, requested: Surface = 'agent'): SurfaceConnection => {
  const surface = surfaceOf(connector, requested)
  if (!surface) {
    throw new Error(`${connector.name} can't be connected to ${SURFACE_USERS[requested]}.`)
  }

  return surface
}

export const connectorsConnect = async (
  service: string,
  options: ConnectorsConnectOptionValues,
  command: BaseCommand,
) => {
  const { siteInfo } = command.netlify

  await command.authenticate()

  if (!hasProject(command)) {
    return logAndThrowError(
      `Connecting ${service} needs a project. Run this in a linked folder or pass --project <project>.`,
    )
  }

  let connector: ProjectConnector
  let target: SurfaceConnection
  try {
    connector = await fetchProjectConnector(command, service)
    target = surfaceToConnect(connector, options.surface)
  } catch (error_) {
    return logAndThrowError(`Failed to connect ${service}: ${(error_ as Error).message}`)
  }

  const { surface } = target
  const logConnected = () => {
    logJson({ service: connector.service, surface, status: 'connected' })
    log(`${chalk.greenBright('Connected')}: ${connector.name} to ${SURFACE_USERS[surface]} of ${siteInfo.name}`)
  }

  if (target.status === 'connected') {
    logConnected()
    return
  }

  if (options.check) {
    logJson({ service: connector.service, surface, status: 'pending' })
    log('Status: pending')
    return
  }

  const url = connectUrl(siteInfo.name, connector, surface)
  const steps = connectSteps(connector, surface)
  const checkCommand = `netlify connectors:connect ${connector.service} --surface ${surface} --check${projectFlag(options.project)}`

  log(`Opening the Connectors page of ${siteInfo.name} to connect ${connector.name}:`)
  log(`> ${url}`)
  log(steps)
  const browserOpened = await openBrowser({ url, silentBrowserNoneError: true })

  if (!browserOpened && !isInteractive()) {
    logJson({
      service: connector.service,
      surface,
      status: 'pending',
      url,
      user_next_steps: `Open the URL. ${steps}`,
      check_command: checkCommand,
      agent_next_steps:
        'Give the user the URL and user_next_steps. Then poll the check_command for up to ten minutes to see if it is connected, or wait for them to tell you and then use check_command after.',
    })
    log()
    log(`After connecting, run: ${checkCommand}`)
    return
  }

  const spinner = startSpinner({ text: `Waiting for ${connector.name} to be connected...` })
  try {
    await pWaitFor(
      async () => surfaceOf(await fetchProjectConnector(command, connector.service), surface)?.status === 'connected',
      { interval: CONNECTED_INTERVAL, timeout: { milliseconds: CONNECTED_TIMEOUT } },
    )
    stopSpinner({ spinner })
  } catch (error_) {
    stopSpinner({ spinner, error: true })

    return logAndThrowError(
      (error_ as Error).name === 'TimeoutError'
        ? `Timed out waiting for ${connector.name} to be connected. Finish at ${url}, then run ${checkCommand}`
        : `Failed to connect ${connector.name}: ${(error_ as Error).message}`,
    )
  }

  logConnected()
}

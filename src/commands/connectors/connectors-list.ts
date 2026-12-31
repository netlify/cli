import AsciiTable from 'ascii-table'

import { startSpinner, stopSpinner } from '../../lib/spinner.js'
import { chalk, log, logAndThrowError, logJson } from '../../utils/command-helpers.js'
import { projectFlag } from '../agents/output.js'
import type BaseCommand from '../base-command.js'
import type { ConnectorsListOptionValues } from './option_values.js'
import { fetchProjectConnectors, fetchUserConnections, hasProject, STATUS_LABELS, SURFACE_LABELS } from './utils.js'

const dateOf = (connectedAt: string | null) => (connectedAt ? new Date(connectedAt).toLocaleDateString() : '')

const listProjectConnectors = async (command: BaseCommand, { project: given }: ConnectorsListOptionValues) => {
  const { name: project } = command.netlify.siteInfo
  const connectors = await fetchProjectConnectors(command)
  const rows = connectors.flatMap(({ service, name, surfaces }) =>
    surfaces.filter(({ status }) => status !== 'not_connected').map((surface) => ({ service, name, ...surface })),
  )

  const table = new AsciiTable(`Connectors of ${project}`)
  table.setHeading('SERVICE', 'NAME', 'USED BY', 'STATUS', 'ACCOUNT', 'CONNECTED')
  rows.forEach((row) => {
    table.addRow(
      row.service,
      row.name,
      SURFACE_LABELS[row.surface],
      STATUS_LABELS[row.status],
      row.account ?? '',
      dateOf(row.connected_at),
    )
  })

  return {
    rows,
    table,
    empty: `No connectors are connected to ${project}.`,
    hint: `netlify connectors:connect <service>${projectFlag(given)}`,
  }
}

const listUserConnections = async (command: BaseCommand) => {
  const rows = await fetchUserConnections(command)

  const table = new AsciiTable('Your connectors')
  table.setHeading('ID', 'SERVICE', 'NAME', 'STATUS', 'ACCOUNT', 'CONNECTED', 'PROJECTS')
  rows.forEach((row) => {
    const hidden = row.hidden_projects > 0 ? [`${row.hidden_projects.toString()} hidden`] : []
    table.addRow(
      row.id,
      row.service,
      row.name,
      STATUS_LABELS[row.status],
      row.account ?? '',
      dateOf(row.connected_at),
      [...row.projects, ...hidden].join(', '),
    )
  })

  return {
    rows,
    table,
    empty: 'You have no connectors.',
    hint: 'netlify connectors:connect <service> --project <project>',
  }
}

export const connectorsList = async (options: ConnectorsListOptionValues, command: BaseCommand) => {
  await command.authenticate()

  const spinner = startSpinner({ text: 'Fetching connectors...' })
  let listed: Awaited<ReturnType<typeof listProjectConnectors | typeof listUserConnections>>
  try {
    listed = await (hasProject(command) ? listProjectConnectors(command, options) : listUserConnections(command))
    stopSpinner({ spinner })
  } catch (error_) {
    stopSpinner({ spinner, error: true })

    return logAndThrowError(`Failed to list connectors: ${(error_ as Error).message}`)
  }

  if (options.json) {
    logJson(listed.rows)
    return
  }

  if (listed.rows.length === 0) {
    log(chalk.yellow(listed.empty))
    log()
    log('Connect one with:')
    log(`  ${chalk.cyan(listed.hint)}`)
    return
  }

  log(listed.table.toString())
}

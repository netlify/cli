import { Option, type Command } from 'commander'

import { chalk } from '../../utils/command-helpers.js'
import requiresSiteInfoWithProject from '../../utils/hooks/requires-site-info-with-project.js'
import type BaseCommand from '../base-command.js'
import type {
  ConnectorsConnectOptionValues,
  ConnectorsDisconnectOptionValues,
  ConnectorsListOptionValues,
  ConnectorsOptionValues,
} from './option_values.js'
import { SURFACES } from './utils.js'

const PROJECT_OPTION = ['--project <project>', 'project ID or name (if not in a linked directory)'] as const

const surfaceOption = (description = 'what uses the connector: agent runs or the live app') =>
  new Option('--surface <surface>', description).choices(SURFACES)

const resolvesProject = async (command: Command) => {
  const { netlify } = command as BaseCommand
  if (command.opts<{ project?: string }>().project || netlify.site.id) {
    await requiresSiteInfoWithProject(command)
  }
}

const connectors = (_options: ConnectorsOptionValues, command: BaseCommand) => {
  command.help()
}

export const createConnectorsCommand = (program: BaseCommand) => {
  program
    .command('connectors:list')
    .description(
      `List the connectors of a project, or your own
Lists the connectors of the linked project or the one --project names. Anywhere else, lists your own connectors and the projects that use them.`,
    )
    .option('--json', 'output result as JSON')
    .option(...PROJECT_OPTION)
    .hook('preAction', resolvesProject)
    .addExamples([
      'netlify connectors:list',
      'netlify connectors:list --project my-site-name',
      'netlify connectors:list --json',
    ])
    .action(async (options: ConnectorsListOptionValues, command: BaseCommand) => {
      const { connectorsList } = await import('./connectors-list.js')
      await connectorsList(options, command)
    })

  program
    .command('connectors:connect')
    .argument('<service>', 'the connector to connect, such as `airtable`')
    .description(
      `Connect a service to a project
Opens the project's Connectors page, where you sign in to the service, and waits for the connection. Agent runs use it unless --surface runtime names the live app.`,
    )
    .addOption(surfaceOption('what uses the connector: agent runs (default) or the live app'))
    .option('--check', 'report whether the service is connected, without opening the page')
    .option('--json', 'output result as JSON')
    .option(...PROJECT_OPTION)
    .hook('preAction', resolvesProject)
    .addExamples([
      'netlify connectors:connect airtable',
      'netlify connectors:connect airtable --surface runtime',
      'netlify connectors:connect airtable --surface runtime --check',
      'netlify connectors:connect airtable --project my-site-name',
    ])
    .action(async (service: string, options: ConnectorsConnectOptionValues, command: BaseCommand) => {
      const { connectorsConnect } = await import('./connectors-connect.js')
      await connectorsConnect(service, options, command)
    })

  program
    .command('connectors:disconnect')
    .argument('<service>', 'the connector to disconnect, or the ID of one of your own')
    .description(
      `Disconnect a service from a project, or one of your own from every project
Without a linked project or --project, removes your own connection from every project that uses it.`,
    )
    .addOption(surfaceOption())
    .option('--json', 'output result as JSON')
    .option(...PROJECT_OPTION)
    .hook('preAction', resolvesProject)
    .addExamples([
      'netlify connectors:disconnect airtable --surface runtime',
      'netlify connectors:disconnect airtable --project my-site-name --force',
    ])
    .action(async (service: string, options: ConnectorsDisconnectOptionValues, command: BaseCommand) => {
      const { connectorsDisconnect } = await import('./connectors-disconnect.js')
      await connectorsDisconnect(service, options, command)
    })

  const name = chalk.greenBright('`connectors`')

  return program
    .command('connectors')
    .description(
      `Manage the connectors of a project, or your own
The ${name} command connects third-party services to a project, for its agent runs or its live app, so they reach those services without API keys in the code.`,
    )
    .addExamples([
      'netlify connectors:list',
      'netlify connectors:connect airtable --surface runtime',
      'netlify connectors:disconnect airtable --surface runtime',
    ])
    .action(connectors)
}

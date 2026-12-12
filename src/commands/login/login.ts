import type { OptionValues } from 'commander'

import { chalk, exit, getToken, log, logAndThrowError } from '../../utils/command-helpers.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import type { TokenLocation } from '../../utils/types.js'
import type BaseCommand from '../base-command.js'

const msg = function (location: TokenLocation) {
  switch (location) {
    case 'env':
      return 'via process.env.NETLIFY_AUTH_TOKEN set in your terminal session'
    case 'flag':
      return 'via CLI --auth flag'
    case 'config':
      return 'via netlify config on your machine'
    case 'keychain':
      return "via your operating system's keychain"
    default:
      return ''
  }
}

interface LoginOptions extends OptionValues {
  new?: boolean
  request?: string
  check?: string
  json?: boolean
}

export const login = async (options: LoginOptions, command: BaseCommand) => {
  if (options.request && options.check) {
    return logAndThrowError('`--request` and `--check` are mutually exclusive')
  }

  if (options.request) {
    const { loginRequest } = await import('./login-request.js')
    await loginRequest(options.request, command.netlify.apiOpts)
    return
  }

  if (options.check) {
    const { loginCheck } = await import('./login-check.js')
    await loginCheck(options, command.netlify.apiOpts, command.netlify.globalConfig)
    return
  }

  const [accessToken, location] = await getToken()

  command.setAnalyticsPayload({ new: options.new })

  if (accessToken && !options.new) {
    log(`Already logged in ${msg(location)}`)
    log()
    // Agents run this when an older @netlify/mcp, which only reads config.json, says they're logged out
    if (location === 'keychain' && !isInteractive()) {
      log(
        `If another tool says you're not logged in, it may not support tokens stored in your operating system's keychain yet. For the Netlify MCP server, update ${chalk.cyanBright(
          '@netlify/mcp',
        )}, then restart your agent or editor.`,
      )
      log()
    }
    log(`Run ${chalk.cyanBright('netlify status')} for account details`)
    log()
    log(`or run ${chalk.cyanBright('netlify switch')} to switch accounts`)
    log()
    log(`To see all available commands run: ${chalk.cyanBright('netlify help')}`)
    log()
    return exit()
  }

  await command.expensivelyAuthenticate()
}

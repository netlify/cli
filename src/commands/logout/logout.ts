import { exit, getToken, log } from '../../utils/command-helpers.js'
import { track } from '../../utils/telemetry/index.js'
import type BaseCommand from '../base-command.js'
import type { LogoutOptionValues } from './option_values.js'

export const logout = async (_options: LogoutOptionValues, command: BaseCommand) => {
  const [accessToken, location] = await getToken()

  if (!accessToken) {
    log(`Already logged out`)
    log()
    log('To login run "netlify login"')
    exit()
  }

  await track('user_logout')

  // Keep stored tokens so `netlify switch` can return to this account without logging in again
  command.netlify.globalConfig.set('userId', null)

  if (location === 'env') {
    log('The "process.env.NETLIFY_AUTH_TOKEN" is still set in your terminal session')
    log()
    log('To logout completely, unset the environment variable')
    log()
    exit()
  }

  log(`Logging you out of Netlify. Come back soon!`)
}

import type BaseCommand from '../base-command.js'
import type { LogoutOptionValues } from './option_values.js'

export const createLogoutCommand = (program: BaseCommand) =>
  program
    .command('logout', { hidden: true })
    .description('Logout of your Netlify account and delete its saved auth token from this device')
    .option('--all', 'Delete the saved auth tokens for every account on this device')
    .action(async (options: LogoutOptionValues, command: BaseCommand) => {
      const { logout } = await import('./logout.js')
      await logout(options, command)
    })

import { chalk, log } from '../../utils/command-helpers.js'
import { promptSelect } from '../../utils/prompts/index.js'
import type BaseCommand from '../base-command.js'
import { login } from '../login/login.js'
import type { SwitchOptionValues } from './option_values.js'

const LOGIN_NEW = 'I would like to login to a new account'

interface StoredUser {
  id: string
  name?: string
  email: string
}

export const switchCommand = async (options: SwitchOptionValues, command: BaseCommand) => {
  // FIXME(@netlify/dev-utils): `GlobalConfigStore` values are untyped
  const users = (command.netlify.globalConfig.get('users') || {}) as Record<string, StoredUser>
  const availableUsersChoices = Object.values(users).reduce<Record<string, string>>(
    (prev, current) =>
      Object.assign(prev, { [current.id]: current.name ? `${current.name} (${current.email})` : current.email }),
    {},
  )

  if (options.email) {
    const matchedUser = Object.values(users).find((user) => user.email === options.email)
    if (matchedUser) {
      command.netlify.globalConfig.set('userId', matchedUser.id)
      log('')
      log(`You're now using ${chalk.bold(availableUsersChoices[matchedUser.id])}.`)
      return
    }
    log(`No account found matching ${chalk.bold(options.email)}, showing all available accounts.`)
    log('')
  }

  const accountSwitchChoice = await promptSelect({
    message: 'Please select the account you want to use',
    options: [...Object.entries(availableUsersChoices).map(([, val]) => ({ value: val })), { value: LOGIN_NEW }],
  })

  if (accountSwitchChoice === LOGIN_NEW) {
    await login({ new: true }, command)
  } else {
    const selectedAccount = Object.entries(availableUsersChoices).find(
      ([, availableUsersChoice]) => availableUsersChoice === accountSwitchChoice,
    )
    // @ts-expect-error FIXME: `find` can return `undefined`
    command.netlify.globalConfig.set('userId', selectedAccount[0])
    log('')
    // @ts-expect-error FIXME: `find` can return `undefined`
    log(`You're now using ${chalk.bold(selectedAccount[1])}.`)
  }
}

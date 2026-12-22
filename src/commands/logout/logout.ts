import {
  describeSavedAccount,
  forgetStoredAccount,
  formatAccountList,
  getSavedAccountIds,
} from '../../lib/secure-storage.js'
import { chalk, exit, getToken, log, warn } from '../../utils/command-helpers.js'
import { track } from '../../utils/telemetry/index.js'
import type BaseCommand from '../base-command.js'
import type { LogoutOptionValues } from './option_values.js'

type GlobalConfig = BaseCommand['netlify']['globalConfig']

const warnKeychainUnchecked = (unchecked: { account: string; userId: string }[], error: Error): void => {
  const isOne = unchecked.length === 1
  warn(`Deleted the plaintext auth token${isOne ? '' : 's'} for ${unchecked
    .map(({ account }) => account)
    .join(', ')}, but couldn't check your keychain for an older copy: ${error.message}
If you used the keychain with ${isOne ? 'this account' : 'these accounts'} before, delete the "netlify-cli" keychain ${
    isOne ? 'entry' : 'entries'
  } for ${unchecked.map(({ userId }) => userId).join(', ')} yourself.`)
}

const forgetAccounts = async (globalConfig: GlobalConfig, userIds: string[], retryHint: string): Promise<void> => {
  const forgotten: string[] = []
  const unchecked: { account: string; userId: string }[] = []
  let uncheckedError: Error | undefined
  // One at a time, so the OS shows at most one keychain dialog at once
  for (const userId of userIds) {
    const account = describeSavedAccount(globalConfig, userId)
    const result = await forgetStoredAccount(globalConfig, userId)
    if (result.status === 'kept') {
      warn(`Could not delete the auth token for ${account} from your keychain: ${result.error.message}
Unlock your keychain or allow access, then ${retryHint}.`)
    } else if (result.status === 'keychainUnchecked') {
      unchecked.push({ account, userId })
      uncheckedError = result.error
    } else {
      forgotten.push(account)
    }
  }
  if (forgotten.length === 1) log(`Deleted the saved auth token for ${forgotten[0]}.`)
  if (forgotten.length > 1) log(`Deleted the saved auth tokens for ${forgotten.length.toString()} accounts.`)
  if (uncheckedError) warnKeychainUnchecked(unchecked, uncheckedError)
}

const warnAboutRemainingAccounts = (globalConfig: GlobalConfig, handledUserId?: string): void => {
  const remaining = getSavedAccountIds(globalConfig).filter((userId) => userId !== handledUserId)
  if (remaining.length === 0) return
  const isOne = remaining.length === 1
  const other = handledUserId ? 'other ' : ''
  const asWell = handledUserId ? ' as well' : ''
  warn(
    `${remaining.length.toString()} ${other}account${isOne ? ' on this device still has a' : 's on this device still have'} saved auth token${isOne ? '' : 's'}:
${formatAccountList(globalConfig, remaining)}
To delete ${isOne ? 'it' : 'them'}${asWell}, run ${chalk.cyanBright('netlify logout --all')}.`,
  )
}

const handleStoredTokens = async (
  options: LogoutOptionValues,
  globalConfig: GlobalConfig,
  currentUserId: string | undefined,
): Promise<void> => {
  if (options.all) {
    await forgetAccounts(
      globalConfig,
      getSavedAccountIds(globalConfig),
      `run ${chalk.cyanBright('netlify logout --all')} again`,
    )
    return
  }
  if (!currentUserId) return
  await forgetAccounts(
    globalConfig,
    [currentUserId],
    `run ${chalk.cyanBright('netlify switch')} to select the account and ${chalk.cyanBright('netlify logout')} again`,
  )
  warnAboutRemainingAccounts(globalConfig, currentUserId)
}

const exitAlreadyLoggedOut = (globalConfig: GlobalConfig): never => {
  log(`Already logged out`)
  log()
  log('To login run "netlify login"')
  warnAboutRemainingAccounts(globalConfig)
  return exit()
}

const exitWithEnvTokenStillSet = (): never => {
  log('The "process.env.NETLIFY_AUTH_TOKEN" is still set in your terminal session')
  log()
  log('To logout completely, unset the environment variable')
  log()
  return exit()
}

export const logout = async (options: LogoutOptionValues, command: BaseCommand) => {
  const { globalConfig } = command.netlify
  const [accessToken, location] = await getToken()
  const currentUserId = (globalConfig.get('userId') as string | null | undefined) ?? undefined
  const savedAccountIds = getSavedAccountIds(globalConfig)
  // A locked keychain hides the token without logging the account out, so a selected account still counts
  const hasSelectedAccount = currentUserId != null && savedAccountIds.includes(currentUserId)
  const hasTokensToDelete = Boolean(options.all) && savedAccountIds.length > 0

  if (!accessToken && !hasSelectedAccount && !hasTokensToDelete) exitAlreadyLoggedOut(globalConfig)

  await track('user_logout', { all: Boolean(options.all) })

  await handleStoredTokens(options, globalConfig, currentUserId)
  globalConfig.set('userId', null)

  if (location === 'env') exitWithEnvTokenStillSet()

  log(`Logging you out of Netlify. Come back soon!`)
}

import { methods, type NetlifyAPI } from '@netlify/api'
import AsciiTable from 'ascii-table'
import type { OptionValues } from 'commander'

import { chalk, logAndThrowError, exit, log, logJson } from '../../utils/command-helpers.js'
import type BaseCommand from '../base-command.js'
import { recordAgentRunnerApiCall } from './agent-runner-call-log.js'
import { fetchAgentRunnerOperationIds, formatDataKeys, type ListedApiMethod } from './agent-runner-operations.js'

type ApiMethodName = keyof NetlifyAPI
type ApiMethod = (payload: unknown) => Promise<unknown>

const isValidApiMethod = (api: NetlifyAPI, apiMethod: string): apiMethod is ApiMethodName =>
  Object.hasOwn(api, apiMethod)

const isCallable = (value: unknown): value is ApiMethod => typeof value === 'function'

const logAllMethods = () => {
  const table = new AsciiTable(`Netlify API Methods`)
  table.setHeading('API Method', 'Docs Link')
  methods.forEach((method) => {
    const { operationId } = method
    table.addRow(operationId, `https://open-api.netlify.com/#operation/${operationId}`)
  })
  log(table.toString())
  log()
  log('Above is a list of available API methods')
}

const logAgentRunnerMethods = (operationIds: Set<string>) => {
  const table = new AsciiTable(`Netlify API Methods`)
  table.setHeading('API Method', '--data keys')
  ;(methods as ListedApiMethod[])
    .filter((method) => operationIds.has(method.operationId))
    .forEach((method) => {
      table.addRow(method.operationId, formatDataKeys(method))
    })
  log(table.toString())
  log()
  log('Above are the API methods this agent run can call. Keys marked * are required.')
  log(`Pass the request body as the ${chalk.cyanBright('body')} key of ${chalk.cyanBright('--data')}.`)
}

export const apiCommand = async (apiMethodName: string, options: OptionValues, command: BaseCommand) => {
  if (options.list) {
    const agentRunnerOperationIds = await fetchAgentRunnerOperationIds(command)
    if (agentRunnerOperationIds) {
      logAgentRunnerMethods(agentRunnerOperationIds)
    } else {
      logAllMethods()
    }
    log(`To run a method use "${chalk.cyanBright('netlify api methodName')}"`)
    exit()
  }

  if (!apiMethodName) {
    return logAndThrowError(`You must provide an API method. Run "netlify api --list" to see available methods`)
  }

  try {
    await callApiMethod(apiMethodName, options, command)
  } catch (error) {
    recordAgentRunnerApiCall(apiMethodName, 'error')
    throw error
  }
  recordAgentRunnerApiCall(apiMethodName, 'success')
}

const callApiMethod = async (apiMethodName: string, options: OptionValues, command: BaseCommand) => {
  const { api } = command.netlify

  // Calling `api[apiMethodName]` unions every method signature, which TS can't represent (TS2590), so read
  // the method dynamically and narrow it to one signature.
  const apiMethod: unknown = isValidApiMethod(api, apiMethodName) ? Reflect.get(api, apiMethodName) : undefined
  if (!isCallable(apiMethod)) {
    return logAndThrowError(
      `"${apiMethodName}"" is not a valid api method. Run "netlify api --list" to see available methods`,
    )
  }

  let payload
  if (options.data) {
    if (typeof options.data === 'string') {
      try {
        payload = JSON.parse(options.data)
      } catch {
        const received = options.data.length > 80 ? `${options.data.slice(0, 80)}…` : options.data
        return logAndThrowError(
          `Invalid JSON provided to the ${chalk.cyanBright('--data')} flag.
Received: ${received}
The --data flag expects a JSON object of API parameters, e.g. --data '{"site_id":"123456"}'.
Note: key=value pairs are not accepted; use JSON syntax instead.`,
        )
      }
    } else {
      payload = options.data
    }
  } else {
    payload = {}
  }
  try {
    const apiResponse = await apiMethod.call(api, payload)
    logJson(apiResponse)
  } catch (error_) {
    if (error_ instanceof Error && error_.message.includes('Missing required path variable')) {
      const apiMethods = methods as { operationId: string; parameters: { path?: Record<string, unknown> } }[]
      const pathVariables = apiMethods.find((method) => method.operationId === apiMethodName)?.parameters.path ?? {}
      const requiredNames = Object.keys(pathVariables).join(', ')
      return logAndThrowError(
        `${error_.message}
The ${chalk.cyanBright('--data')} flag must include the path variable(s) required by ${apiMethodName}${
          requiredNames ? `: ${requiredNames}` : ''
        }, e.g. --data '{"site_id":"123456"}'`,
      )
    }
    return logAndThrowError(error_)
  }
}

import { basename } from 'path'

import { closest } from 'fastest-levenshtein'
import { confirm } from '@inquirer/prompts'

import { chalk, exit, logError, type NormalizedCachedConfigConfig } from '../../utils/command-helpers.js'
import { EXIT_CODES } from '../../utils/exit-codes.js'
import { isInteractive } from '../../utils/scripted-commands.js'
import type BaseCommand from '../base-command.js'

import { getRecipe, listRecipes } from './common.js'
import type { RecipesOptionValues } from './option_values.js'

const SUGGESTION_TIMEOUT = 1e4

export interface RunRecipeOptions {
  args: string[]
  command?: BaseCommand
  config: NormalizedCachedConfigConfig
  repositoryRoot: string
}

export const runRecipe = async ({
  args,
  command,
  config,
  recipeName,
  repositoryRoot,
}: RunRecipeOptions & { recipeName: string }) => {
  const recipe = await getRecipe(recipeName)

  return recipe.run({ args, command, config, repositoryRoot })
}

export const recipesCommand = async (
  recipeName: string,
  options: RecipesOptionValues,
  command: BaseCommand,
): Promise<unknown> => {
  const { config, repositoryRoot } = command.netlify
  const sanitizedRecipeName = basename(recipeName || '').toLowerCase()

  if (sanitizedRecipeName.length === 0) {
    return command.help()
  }

  const args = command.args.slice(1)

  try {
    return await runRecipe({ args, command, config, recipeName: sanitizedRecipeName, repositoryRoot })
  } catch (error) {
    if (
      // The ESM loader throws this instead of MODULE_NOT_FOUND
      (error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND'
    ) {
      throw error
    }

    const recipes = await listRecipes()
    const suggestion = closest(
      recipeName,
      recipes.map(({ name }) => name),
    )
    const didYouMean = `${chalk.yellow(recipeName)} is not a valid recipe name. Did you mean ${chalk.blue(suggestion)}?`
    if (!isInteractive()) {
      logError(didYouMean)
      return exit(EXIT_CODES.USAGE_ERROR)
    }
    const applySuggestion = await confirm(
      { message: didYouMean, default: false },
      { signal: AbortSignal.timeout(SUGGESTION_TIMEOUT) },
    ).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortPromptError') {
        return false
      }
      throw error
    })

    if (applySuggestion) {
      return recipesCommand(suggestion, options, command)
    }
    return exit(EXIT_CODES.USAGE_ERROR)
  }
}

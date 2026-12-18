import { getStore, listStores } from '@netlify/blobs'
import pMap from 'p-map'

import type BaseCommand from '../../commands/base-command.js'
import type { RunRecipeOptions } from '../../commands/recipes/recipes.js'
import { logAndThrowError, log } from '../../utils/command-helpers.js'
import { promptConfirm } from '../../utils/prompts/index.js'

export const description = 'Migrate legacy Netlify Blobs stores'

const BLOB_OPS_CONCURRENCY = 5

export const run = async ({ args, command }: RunRecipeOptions & { command: BaseCommand }) => {
  if (args.length !== 1) {
    return logAndThrowError(`Usage: netlify recipes blobs-migrate <name of store>`)
  }

  const [storeName] = args
  const { api, siteInfo } = command.netlify
  const clientOptions = {
    apiURL: `${api.scheme}://${api.host}`,
    siteID: siteInfo.id,
    token: api.accessToken ?? '',
  }

  // The store we'll copy from.
  const oldStore = getStore({
    ...clientOptions,
    name: `netlify-internal/legacy-namespace/${storeName}`,
  })

  // The store we'll write to.
  const newStore = getStore({
    ...clientOptions,
    name: storeName,
  })
  const { blobs } = await oldStore.list()

  if (blobs.length === 0) {
    log(`Store '${storeName}' does not exist or is empty, so there's nothing to migrate.`)
    return
  }

  const { stores } = await listStores(clientOptions)

  if (stores.includes(storeName)) {
    const confirmExistingStore = await promptConfirm({
      message: `The store '${storeName}' already exists in the new format, which means it has already been migrated or it has been used with a newer version of the Netlify Blobs client. If you continue with the migration, any blobs from the legacy store will overwrite newer entries that have the same key. Do you want to proceed?`,
      initialValue: false,
    })

    if (!confirmExistingStore) {
      return
    }
  }

  const confirmMigration = await promptConfirm({
    message: `You're about to migrate the store '${storeName}' with ${blobs.length} blobs. Do you want to proceed?`,
  })

  if (!confirmMigration) {
    return
  }

  await pMap(
    blobs,
    async (blob) => {
      log(`Migrating blob with key '${blob.key}'...`)

      const result = await oldStore.getWithMetadata(blob.key)

      if (result === null) {
        return
      }

      await newStore.set(blob.key, result.data, { metadata: result.metadata })
    },
    { concurrency: BLOB_OPS_CONCURRENCY },
  )

  log('Verifying data in the new store...')

  const { blobs: newBlobs } = await newStore.list()
  const blobsMap = new Map<string, string>(newBlobs.map((blob) => [blob.key, blob.etag]))

  // Before deleting anything, let's first verify that all entries that exist
  // in the old store are now also on the new store, with the same etag.
  if (!blobs.every((blob) => blobsMap.get(blob.key) === blob.etag)) {
    return logAndThrowError(`Failed to migrate some blobs. Try running the command again.`)
  }

  try {
    await pMap(blobs, (blob) => oldStore.delete(blob.key), { concurrency: BLOB_OPS_CONCURRENCY })
  } catch {
    return logAndThrowError('Failed to remove legacy store after migration. Try running the command again.')
  }

  log(`Store '${storeName}' has been migrated successfully.`)
}

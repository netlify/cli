import type { NetlifyAPI } from '@netlify/api'
import { describe, expect, test, vi } from 'vitest'

import { getSiteWithFeatureFlags } from '../../../src/utils/get-site.js'

describe('getSiteWithFeatureFlags', () => {
  test('fetches the site with the CLI feature flags', async () => {
    const getSite = vi
      .fn()
      .mockResolvedValue({ id: 'site-id', name: 'my-site', feature_flags: { netlify_build_framework_server: true } })

    const result = await getSiteWithFeatureFlags({ getSite } as unknown as NetlifyAPI, 'site-id')

    expect(getSite).toHaveBeenCalledWith({ siteId: 'site-id', feature_flags: 'cli' })
    expect(result?.feature_flags).toEqual({ netlify_build_framework_server: true })
  })

  test('returns undefined when the request fails', async () => {
    const getSite = vi.fn().mockRejectedValue(new Error('nope'))

    const result = await getSiteWithFeatureFlags({ getSite } as unknown as NetlifyAPI, 'site-id')

    expect(result).toBeUndefined()
  })
})

import type { NetlifyAPI } from '@netlify/api'
import { describe, expect, test, vi } from 'vitest'

import { getSiteWithFeatureFlags } from '../../../src/utils/get-site.js'
import type { SiteInfo } from '../../../src/utils/types.js'

const site = { id: 'site-id', name: 'my-site' } as SiteInfo

describe('getSiteWithFeatureFlags', () => {
  test('fetches the site with the CLI feature flags', async () => {
    const getSite = vi.fn().mockResolvedValue({ ...site, feature_flags: { netlify_build_framework_server: true } })

    const result = await getSiteWithFeatureFlags({ getSite } as unknown as NetlifyAPI, site)

    expect(getSite).toHaveBeenCalledWith({ siteId: 'site-id', feature_flags: 'cli' })
    expect(result.feature_flags).toEqual({ netlify_build_framework_server: true })
  })

  test('falls back to the site it was given when the request fails', async () => {
    const getSite = vi.fn().mockRejectedValue(new Error('nope'))

    const result = await getSiteWithFeatureFlags({ getSite } as unknown as NetlifyAPI, site)

    expect(result).toBe(site)
  })
})

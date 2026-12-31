import process from 'process'

import fetch from 'node-fetch'
import { describe, test } from 'vitest'

import { withDevServer } from '../../utils/dev-server.js'
import { withSiteBuilder, type SiteBuilder } from '../../utils/site-builder.js'

// Edge functions run on Deno, which throws IO errors on Windows in the CI.
const isWindows = process.platform === 'win32'

const withSignInFixture = (builder: SiteBuilder) =>
  builder
    .withContentFile({
      path: 'netlify/functions/dashboard.mjs',
      content: `
      export default async (req, context) => {
        if (!context.user) {
          return new Response('Sign in', { status: 401, headers: { 'x-nf-sign-in': '1' } })
        }

        return Response.json(context.user)
      }
      export const config = { path: '/dashboard' }
      `,
    })
    .withContentFile({
      path: 'netlify/functions/always.mjs',
      content: `
      export default async () => new Response('Sign in', { status: 401, headers: { 'x-nf-sign-in': '1' } })
      export const config = { path: '/always' }
      `,
    })
    .withContentFile({
      path: 'netlify/edge-functions/admin.mjs',
      content: `
      export default async (req, context) => {
        if (!context.user) {
          return new Response('Sign in', { status: 401, headers: { 'x-nf-sign-in': '/admin?from=edge' } })
        }

        return Response.json(context.user)
      }
      export const config = { path: '/admin' }
      `,
    })

const signIn = async (serverURL: string, fields: Record<string, string>) => {
  const response = await fetch(new URL('/.netlify/dev/sign-in', serverURL), {
    method: 'POST',
    body: new URLSearchParams(fields),
    redirect: 'manual',
  })
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''

  return { cookie, response }
}

describe.skipIf(isWindows)('local sign-in', () => {
  test('shows the sign-in page when a function or edge function asks for it', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await withSignInFixture(builder).build()

      await withDevServer({ cwd: builder.directory }, async (server) => {
        const functionResponse = await fetch(new URL('/dashboard?tab=1', server.url))
        t.expect(functionResponse.status).toBe(401)
        t.expect(functionResponse.headers.get('cache-control')).toBe('private, no-store')
        t.expect(await functionResponse.text()).toContain('name="redirect" value="/dashboard?tab=1"')

        const edgeResponse = await fetch(new URL('/admin', server.url))
        t.expect(edgeResponse.status).toBe(401)
        t.expect(await edgeResponse.text()).toContain('name="redirect" value="/admin?from=edge"')
      })
    })
  })

  test('signs the visitor in and sets `context.user`', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await withSignInFixture(builder).build()

      await withDevServer({ cwd: builder.directory }, async (server) => {
        const { cookie, response } = await signIn(server.url, {
          email: 'jane@example.com',
          id: 'user-1',
          duration: '5',
          redirect: '/dashboard',
        })
        t.expect(response.status).toBe(303)
        t.expect(response.headers.get('location')).toBe('/dashboard')
        t.expect(cookie).toMatch(/^nf_dev_user=/)

        const functionUser = await fetch(new URL('/dashboard', server.url), { headers: { cookie } })
        t.expect(await functionUser.json()).toMatchObject({ id: 'user-1', email: 'jane@example.com' })

        const edgeUser = await fetch(new URL('/admin', server.url), { headers: { cookie } })
        t.expect(await edgeUser.json()).toMatchObject({ id: 'user-1', email: 'jane@example.com' })
      })
    })
  })

  test('shows a 403 page when a signed-in visitor is asked to sign in again', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await withSignInFixture(builder).build()

      await withDevServer({ cwd: builder.directory }, async (server) => {
        const { cookie } = await signIn(server.url, { email: 'jane@example.com', id: 'user-1', redirect: '/' })

        const response = await fetch(new URL('/always', server.url), { headers: { cookie } })
        t.expect(response.status).toBe(403)
        t.expect(await response.text()).toContain('jane@example.com')
      })
    })
  })

  test('ignores a user that the client sends in `x-nf-access-info`', async (t) => {
    await withSiteBuilder(t, async (builder) => {
      await withSignInFixture(builder).build()

      await withDevServer({ cwd: builder.directory }, async (server) => {
        const accessInfo = Buffer.from(
          JSON.stringify({ user_id: 'spoofed', email: 'spoofed@example.com', exp: 4102444800 }),
        ).toString('base64')

        const response = await fetch(new URL('/dashboard', server.url), {
          headers: { 'x-nf-access-info': accessInfo },
        })
        t.expect(response.status).toBe(401)
      })
    })
  })
})

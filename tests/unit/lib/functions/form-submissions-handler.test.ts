import type { Request, Response } from 'express'
import { describe, expect, test, vi } from 'vitest'

import { createFormSubmissionHandler } from '../../../../src/lib/functions/form-submissions-handler.js'
import type { FunctionsRegistry } from '../../../../src/lib/functions/registry.js'

interface SubmissionEvent {
  payload: {
    email?: string | string[]
    data: Record<string, unknown>
    human_fields: Record<string, unknown>
    ordered_human_fields: { title: string; name: string; value: unknown }[]
  }
}

const functionsRegistry = {
  get: (name: string) => (name === 'submission-created' ? { name } : undefined),
  getFunctionForURLPath: () => Promise.resolve(null),
} as unknown as FunctionsRegistry

const submitForm = async (body: string, contentType: string) => {
  const req = {
    url: '/',
    method: 'POST',
    headers: { 'content-type': contentType, 'content-length': String(Buffer.byteLength(body)) },
    connection: { remoteAddress: '127.0.0.1' },
    body: Buffer.from(body),
  } as unknown as Request
  const next = vi.fn()

  await createFormSubmissionHandler({ functionsRegistry, siteUrl: 'http://localhost' })(req, {} as Response, next)

  expect(next).toHaveBeenCalledExactlyOnceWith()
  return (JSON.parse(req.body as string) as SubmissionEvent).payload
}

const submitUrlencoded = (fields: [string, string][]) =>
  submitForm(new URLSearchParams(fields).toString(), 'application/x-www-form-urlencoded')

const submitMultipart = (fields: [string, string][]) => {
  const parts = fields.map(
    ([name, value]) => `--boundary\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  )
  return submitForm(`${parts.join('')}--boundary--\r\n`, 'multipart/form-data; boundary=boundary')
}

describe.each([
  { contentType: 'application/x-www-form-urlencoded', submit: submitUrlencoded },
  { contentType: 'multipart/form-data', submit: submitMultipart },
])('createFormSubmissionHandler with $contentType', ({ submit }) => {
  test('passes a repeated field as an array of all its values in order', async () => {
    const payload = await submit([
      ['topping', 'cheese'],
      ['size', 'large'],
      ['topping', 'olives'],
      ['topping', 'cheese'],
    ])
    const topping = ['cheese', 'olives', 'cheese']

    expect(payload.data).toMatchObject({ topping, size: 'large' })
    expect(payload.human_fields).toEqual({ Topping: topping, Size: 'large' })
    expect(payload.ordered_human_fields).toEqual([
      { title: 'Topping', name: 'topping', value: topping },
      { title: 'Size', name: 'size', value: 'large' },
    ])
  })

  test('passes a field sent once as a string', async () => {
    const payload = await submit([
      ['email', 'ada@example.com'],
      ['note', ''],
    ])

    expect(payload.email).toBe('ada@example.com')
    expect(payload.data).toMatchObject({ email: 'ada@example.com', note: '' })
    expect(payload.human_fields).toEqual({ Email: 'ada@example.com', Note: '' })
    expect(payload.ordered_human_fields).toEqual([
      { title: 'Email', name: 'email', value: 'ada@example.com' },
      { title: 'Note', name: 'note', value: '' },
    ])
  })
})

test.each(['__proto__', 'constructor'])('treats an urlencoded field named %s as an ordinary field', async (name) => {
  const payload = await submitUrlencoded([[name, 'value']])

  expect(Object.getOwnPropertyDescriptor(payload.data, name)?.value).toBe('value')
  expect(payload.ordered_human_fields).toEqual([expect.objectContaining({ name, value: 'value' })])
})

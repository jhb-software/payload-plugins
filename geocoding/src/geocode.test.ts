import type { Config, PayloadRequest } from 'payload'

import { describe, expect, test, vi } from 'vitest'

import { geocode } from './geocode.js'
import { payloadGeocodingPlugin } from './plugin.js'

function requestFor(options: Parameters<typeof payloadGeocodingPlugin>[0]): PayloadRequest {
  const config = payloadGeocodingPlugin(options)({} as Config)
  const logger = { error: vi.fn(), warn: vi.fn() }
  return { context: {}, payload: { config, logger } } as unknown as PayloadRequest
}

describe('geocode', () => {
  test('never sends the browser key to Google when no server key is configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const outcome = await geocode({
      address: 'Berlin',
      req: requestFor({ googleMapsApiKey: 'browser-key' }),
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'not_configured' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('answers unavailable instead of throwing when a custom geocoder throws', async () => {
    const outcome = await geocode({
      address: 'Berlin',
      req: requestFor({
        geocoder: () => {
          throw new Error('boom')
        },
      }),
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'unavailable' })
  })

  test('keeps what a throwing geocoder said out of the answer, and logs it for the server', async () => {
    const req = requestFor({
      geocoder: () => {
        throw new Error('GET https://geo.example/?key=secret failed')
      },
    })

    const outcome = await geocode({ address: 'Berlin', req })

    expect(!outcome.ok && outcome.message).not.toContain('secret')
    expect(JSON.stringify(vi.mocked(req.payload.logger.error).mock.calls)).toContain('key=secret')
  })

  test('refuses an address longer than 300 characters without calling the provider', async () => {
    const geocoder = vi.fn()

    const outcome = await geocode({ address: 'a'.repeat(301), req: requestFor({ geocoder }) })

    expect(outcome).toMatchObject({ ok: false, reason: 'invalid_request' })
    expect(geocoder).not.toHaveBeenCalled()
  })

  test('stops calling the provider after 25 different addresses in one request', async () => {
    const geocoder = vi.fn(() =>
      Promise.resolve({
        message: '',
        ok: false as const,
        reason: 'no_results' as const,
      }),
    )
    const req = requestFor({ geocoder })

    const outcomes = []
    for (let i = 0; i < 26; i++) {
      outcomes.push(await geocode({ address: `Street ${i}, Berlin`, req }))
    }

    expect(geocoder).toHaveBeenCalledTimes(25)
    expect(outcomes.at(-1)).toMatchObject({ ok: false, reason: 'quota' })
  })
})

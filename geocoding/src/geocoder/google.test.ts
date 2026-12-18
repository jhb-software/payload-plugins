import { afterEach, describe, expect, test, vi } from 'vitest'

import { createGoogleGeocoder } from './google.js'

const geocoder = createGoogleGeocoder({ apiKey: 'server-key' })

function answer(body: unknown, status = 200) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body, { status }))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Google geocoder', () => {
  test('reports an interpolated partial match as such', async () => {
    answer({
      results: [
        {
          formatted_address: 'Hauptstraße, 10827 Berlin, Germany',
          geometry: { location: { lat: 52.48, lng: 13.35 }, location_type: 'RANGE_INTERPOLATED' },
          partial_match: true,
          place_id: 'p1',
          types: ['route'],
        },
      ],
      status: 'OK',
    })

    const outcome = await geocoder({ address: 'Hauptstraße 999, Berlin' })

    expect(outcome).toMatchObject({
      ok: true,
      results: [{ partialMatch: true, placeId: 'p1', precision: 'interpolated' }],
    })
  })

  test("says how to fix a refused key, keeping Google's message (which can name the server IP) for the logs", async () => {
    answer({
      error_message:
        'This IP, site or mobile application is not authorized. Request received from IP address 203.0.113.7',
      status: 'REQUEST_DENIED',
    })
    const outcome = await geocoder({ address: 'Berlin' })
    expect(outcome).toMatchObject({ ok: false, reason: 'denied' })
    expect(!outcome.ok && outcome.message).toBe(
      'Google answered REQUEST_DENIED. Google refused the API key. Use a key with the Geocoding API enabled that is not restricted by HTTP referrer (server-side requests send no referrer), e.g. via the plugin option `googleServerApiKey`.',
    )
    expect(!outcome.ok && outcome.detail).toContain('203.0.113.7')
  })

  test('tells an exhausted quota apart from a refused key', async () => {
    answer({ status: 'OVER_QUERY_LIMIT' })
    expect(await geocoder({ address: 'Berlin' })).toMatchObject({ ok: false, reason: 'quota' })
  })

  test('reports an HTTP failure as unavailable instead of throwing', async () => {
    answer({}, 500)
    expect(await geocoder({ address: 'Berlin' })).toMatchObject({
      ok: false,
      reason: 'unavailable',
    })
  })

  test('gives up on a Google request that hangs, instead of holding the save open', async () => {
    // Behaves like fetch: settles only when the request's signal aborts.
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error))
        }),
    )

    const outcome = await createGoogleGeocoder({ apiKey: 'server-key', timeoutMs: 20 })({
      address: 'Berlin',
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(!outcome.ok && outcome.message).toBe('Google did not answer within 0.02 s. Retry later.')
  })

  test('refuses an empty address without calling Google', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect(await geocoder({ address: '  ' })).toMatchObject({
      ok: false,
      reason: 'invalid_request',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

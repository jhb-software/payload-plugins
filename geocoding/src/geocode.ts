import type { PayloadRequest } from 'payload'

import type { GeocodeOutcome, GeocodeQuery, Geocoder } from './geocoder/types.js'

import { PLUGIN_SLUG } from './constants.js'
import { getPluginCustom } from './pluginCustom.js'

const NOT_CONFIGURED: GeocodeOutcome = {
  message:
    'No geocoder is configured. Pass `googleServerApiKey` or `geocoder` to payloadGeocodingPlugin.',
  ok: false,
  reason: 'not_configured',
}

/** Longer input is no address: refuse it rather than send it to a paid API. */
const MAX_ADDRESS_LENGTH = 300

/** Distinct provider lookups one request may make, so one save cannot spend the quota. */
const MAX_LOOKUPS_PER_REQUEST = 25

function cacheFor(req: PayloadRequest): Map<string, Promise<GeocodeOutcome>> {
  const key = `${PLUGIN_SLUG}:geocodeCache`
  const existing = req.context[key]
  if (existing instanceof Map) {
    return existing as Map<string, Promise<GeocodeOutcome>>
  }
  const created = new Map<string, Promise<GeocodeOutcome>>()
  req.context[key] = created
  return created
}

/**
 * Geocodes an address with the geocoder configured on `payloadGeocodingPlugin`. Never throws: a
 * failure is `{ ok: false, reason, message }`, and `message` says what to do about it.
 *
 * Identical queries within one request share a single provider call. `language` defaults to the
 * request locale.
 *
 * @example
 * const outcome = await geocode({ req, address: 'Alexanderplatz 1, Berlin', country: 'DE' })
 * if (outcome.ok) {
 *   const { lat, lng } = outcome.results[0].location
 * }
 */
export function geocode(args: { req: PayloadRequest } & GeocodeQuery): Promise<GeocodeOutcome> {
  const { req, ...rest } = args
  const geocoder = getPluginCustom(req.payload.config)?.geocoder
  if (!geocoder) {
    return Promise.resolve(NOT_CONFIGURED)
  }

  const language =
    rest.language ??
    (typeof req.locale === 'string' && req.locale !== 'all' ? req.locale : undefined)
  const query: GeocodeQuery = {
    address: rest.address.trim(),
    country: rest.country?.trim().toUpperCase() || undefined,
    language,
  }

  if (query.address.length > MAX_ADDRESS_LENGTH) {
    return Promise.resolve({
      message: `The address is longer than ${MAX_ADDRESS_LENGTH} characters.`,
      ok: false,
      reason: 'invalid_request',
    })
  }

  const cache = cacheFor(req)
  const key = JSON.stringify([query.address, query.country, query.language])
  let outcome = cache.get(key)
  if (!outcome) {
    outcome =
      cache.size >= MAX_LOOKUPS_PER_REQUEST
        ? Promise.resolve<GeocodeOutcome>({
            message: `One request may geocode at most ${MAX_LOOKUPS_PER_REQUEST} different addresses. Save the rest in another request.`,
            ok: false,
            reason: 'quota',
          })
        : settle(req, geocoder, query)
    cache.set(key, outcome)
  }
  return outcome
}

/**
 * Runs a geocoder so that a custom one that throws or answers an empty list still yields a value,
 * and logs the provider's own words instead of returning them.
 */
async function settle(
  req: PayloadRequest,
  geocoder: Geocoder,
  query: GeocodeQuery,
): Promise<GeocodeOutcome> {
  let outcome: GeocodeOutcome
  try {
    outcome = await geocoder(query)
  } catch (error) {
    outcome = {
      detail: error instanceof Error ? error.message : String(error),
      message: 'The geocoder failed. Retry later.',
      ok: false,
      reason: 'unavailable',
    }
  }
  if (outcome.ok) {
    return outcome.results.length > 0
      ? outcome
      : {
          message: `No place matches "${query.address}". Check the spelling, or add the postal code, city or country.`,
          ok: false,
          reason: 'no_results',
        }
  }
  if (outcome.detail) {
    req.payload.logger.error({
      msg: `Geocoding "${query.address}" failed (${outcome.reason}): ${outcome.detail}`,
    })
  }
  return { message: outcome.message, ok: false, reason: outcome.reason }
}

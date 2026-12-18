/**
 * Short plugin slug used as the prefix for the plugin's REST endpoints and as the key of the
 * plugin's entry in `config.custom` and `req.context`.
 *
 * Endpoints are served under `<routes.api>/<PLUGIN_SLUG>/...`, e.g. `/api/geocoding/search`.
 */
export const PLUGIN_SLUG = 'geocoding'

/** Suffix of the JSON field next to the point that describes the place. */
export const META_SUFFIX = '_meta'

/** Suffix of the hidden text field next to the point that takes an address to geocode. */
export const ADDRESS_SUFFIX = '_address'

/** The names of the fields `geocodingField` creates next to a point field. */
export function fieldNames(pointFieldName: string) {
  return {
    address: pointFieldName + ADDRESS_SUFFIX,
    meta: pointFieldName + META_SUFFIX,
    point: pointFieldName,
  }
}

/** What to try when an address matches no place. */
export const NO_RESULTS_HINT = 'Check the spelling, or add the postal code, city or country.'

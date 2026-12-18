import type { GeocodePrecision } from '../geocoder/types.js'

/** What the `{name}_meta` JSON field stores about the selected or geocoded place. */
export type LocationMeta = {
  /** Set by server-side geocoding: the country the lookup was restricted to, if any. */
  country?: string
  formattedAddress: string
  name: string
  /** Set by server-side geocoding: true when only part of the address matched. */
  partialMatch?: boolean
  /** The provider's ID of the place: a Google place ID for the admin search and the bundled geocoder. */
  placeId: string
  /** Set by server-side geocoding: how exactly the point pins the address. */
  precision?: GeocodePrecision
  /** Set by server-side geocoding: the address the point was geocoded from. */
  query?: string
  /**
   * Set by server-side geocoding: `derived` when the point was geocoded from the document's address
   * fields (the `address` option), `explicit` when from `{name}_address`. A derived point is
   * geocoded again once the address fields no longer match `query` and `country`.
   */
  source?: 'derived' | 'explicit'
  types: string[]
}

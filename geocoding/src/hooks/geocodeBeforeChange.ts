import type { FieldHook, PayloadRequest } from 'payload'

import { ValidationError } from 'payload'

import type { GeocodeFailureReason, GeocodeQuery, GeocodingResult } from '../geocoder/types.js'
import type { GeocodingAddressArgs, GeoCodingFieldConfig } from '../types/GeoCodingFieldConfig.js'
import type { LocationMeta } from '../types/LocationMeta.js'

import { geocode } from '../geocode.js'
import { meetsPrecision } from '../geocoder/precision.js'

type Point = [number, number]

/** What the hooks of one geocoding field agree to write. `undefined` leaves a value as it is. */
type Resolution = {
  /** Why no point could be geocoded. */
  error?: string
  /** Whether the error refuses the save. */
  fatal?: boolean
  meta?: LocationMeta | null
  point?: null | Point
}

type HookArgs = Parameters<FieldHook>[0]

const KEEP: Resolution = {}

/**
 * One resolution per geocoding field per sibling data object. Payload hands the same `siblingData`
 * object to every field of one document, group, array row or block, and a fresh one to each
 * operation, so two documents (or two blocks) never share a result, even within one request.
 */
const resolutions = new WeakMap<object, Map<string, Promise<Resolution>>>()

export function fieldNames(pointFieldName: string) {
  return {
    address: `${pointFieldName}_address`,
    meta: `${pointFieldName}_meta`,
    point: pointFieldName,
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function asPoint(value: unknown): null | Point {
  return Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
    ? [value[0], value[1]]
    : null
}

function samePoint(a: null | Point, b: null | Point): boolean {
  return a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1])
}

/** Whether two queries ask for the same place (the language only changes how it is named). */
function sameQuery(a: GeocodeQuery | undefined, b: GeocodeQuery | undefined): boolean {
  return (
    a?.address === b?.address &&
    (a?.country ?? '').toUpperCase() === (b?.country ?? '').toUpperCase()
  )
}

function toQuery(value: GeocodeQuery | string | undefined): GeocodeQuery | undefined {
  const query = typeof value === 'string' ? { address: value } : value
  if (!query || typeof query.address !== 'string' || query.address.trim() === '') {
    return undefined
  }
  return { ...query, address: query.address.trim() }
}

function isDraftSave(args: HookArgs): boolean {
  return asRecord(args.data)._status === 'draft'
}

function isAutosave(req: PayloadRequest): boolean {
  const autosave = asRecord(req.query).autosave
  return autosave === true || autosave === 'true'
}

function countryFor(config: GeoCodingFieldConfig, args: GeocodingAddressArgs): string | undefined {
  return typeof config.country === 'function' ? config.country(args) : config.country
}

function toMeta(
  result: GeocodingResult,
  query: GeocodeQuery,
  source: LocationMeta['source'],
): LocationMeta {
  return {
    name: result.name,
    ...(query.country && { country: query.country.toUpperCase() }),
    formattedAddress: result.formattedAddress,
    partialMatch: result.partialMatch,
    placeId: result.placeId,
    precision: result.precision,
    query: query.address,
    source,
    types: result.types,
  }
}

async function geocodeTo(
  req: PayloadRequest,
  query: GeocodeQuery,
  config: GeoCodingFieldConfig,
  source: LocationMeta['source'],
  onFailure: (error: string, reason: 'imprecise' | GeocodeFailureReason) => Resolution,
): Promise<Resolution> {
  const outcome = await geocode({ req, ...query })
  if (!outcome.ok) {
    return onFailure(`Could not geocode "${query.address}": ${outcome.message}`, outcome.reason)
  }
  const minPrecision = config.minPrecision ?? 'approximate'
  const result = outcome.results.find((candidate) => meetsPrecision(candidate, minPrecision))
  if (!result) {
    const best = outcome.results[0]
    return onFailure(
      `Could not geocode "${query.address}" exactly enough: the best match "${best.formattedAddress}" is ${best.partialMatch ? 'a partial match' : `only ${best.precision}`}, and this field needs ${minPrecision}. Add the house number or postal code, or set the coordinates directly.`,
      'imprecise',
    )
  }
  return { meta: toMeta(result, query, source), point: [result.location.lng, result.location.lat] }
}

/** Decides, once per field and sibling data object, whether and what to geocode. */
async function resolve(args: HookArgs, config: GeoCodingFieldConfig): Promise<Resolution> {
  const names = fieldNames(config.pointField.name)
  const siblingData = asRecord(args.siblingData)
  const previous = asRecord(args.previousSiblingDoc)
  // Read before any await: the address field's hook clears it once the resolution exists.
  const explicitAddress = siblingData[names.address]

  // A save across all locales carries locale-keyed objects instead of values.
  if (args.req.locale === 'all') {
    return KEEP
  }

  const current: GeocodingAddressArgs = {
    data: asRecord(args.data),
    req: args.req,
    siblingData: { ...previous, ...siblingData },
  }

  // An address sent in `{name}_address` is an explicit request: geocode it, and refuse the save
  // when that fails, drafts included, so the caller learns why.
  const derive = (from: GeocodingAddressArgs): GeocodeQuery | undefined => {
    const query = toQuery(config.address?.(from))
    return query && { ...query, country: query.country ?? countryFor(config, from) }
  }
  // Without a localized meta, a fixed language keeps the stored address in one language whichever
  // locale the caller saves in.
  const language = config.pointField.localized
    ? undefined
    : args.req.payload.config.localization
      ? args.req.payload.config.localization.defaultLocale
      : undefined

  const explicit = toQuery(typeof explicitAddress === 'string' ? explicitAddress : undefined)
  if (explicit) {
    const query = {
      ...explicit,
      country: derive(current)?.country ?? countryFor(config, current),
      language,
    }
    return geocodeTo(args.req, query, config, 'explicit', (error) => ({ error, fatal: true }))
  }

  if (!config.address || isAutosave(args.req)) {
    return KEEP
  }

  const incoming = siblingData[names.point]
  const previousPoint = asPoint(previous[names.point])
  const point = incoming === undefined ? previousPoint : asPoint(incoming)
  // A point the caller set in this change is theirs, whatever the address says.
  if (incoming !== undefined && point !== null && !samePoint(point, previousPoint)) {
    return KEEP
  }

  const derived = derive(current)
  if (!derived) {
    return KEEP
  }
  const query = { language, ...derived }
  const previousMeta = asRecord(previous[names.meta])
  let stale: boolean
  if (previousMeta.source === 'derived') {
    // Compare with what was geocoded, not with the previous version: an autosave or a failed
    // attempt may have stored the new address already.
    stale = !sameQuery(query, {
      address: String(previousMeta.query),
      country: typeof previousMeta.country === 'string' ? previousMeta.country : undefined,
    })
  } else if (previousMeta.source === 'explicit') {
    // A point from `{name}_address` stays until the address fields themselves change.
    const previousQuery =
      args.operation === 'update'
        ? derive({ data: asRecord(args.originalDoc), req: args.req, siblingData: previous })
        : undefined
    stale = !sameQuery(query, previousQuery)
  } else {
    // Entered or picked: someone chose this point.
    stale = false
  }

  // An empty point is filled on every save that is not an autosave: autosaves store the address
  // without geocoding it, and a failure (an outage, a quota) must not stop later saves from trying.
  if (point !== null && !stale) {
    return KEEP
  }

  return geocodeTo(args.req, query, config, 'derived', (error, reason) => {
    const transient = reason === 'unavailable' || reason === 'quota' || reason === 'denied'
    if (point === null) {
      return {
        error,
        fatal: config.pointField.required === true && !isDraftSave(args),
        meta: null,
        point: null,
      }
    }
    // A temporary failure keeps the pin, and its meta still names the address it was geocoded
    // from, so the next save tries again.
    if (transient) {
      return { error }
    }
    // A definite failure (no match, too imprecise) leaves a pin that belongs to the old address.
    // Refuse rather than silently keep or drop it: the caller fixes the address, or sets or
    // clears the coordinates in the same save.
    return {
      error: `${error} The stored coordinates belong to the previous address: correct the address, or set or clear the coordinates.`,
      fatal: true,
    }
  })
}

function resolveOnce(args: HookArgs, config: GeoCodingFieldConfig): Promise<Resolution> {
  const siblingData = asRecord(args.siblingData)
  let byField = resolutions.get(siblingData)
  if (!byField) {
    byField = new Map()
    resolutions.set(siblingData, byField)
  }
  let resolution = byField.get(config.pointField.name)
  if (!resolution) {
    resolution = resolve(args, config)
    byField.set(config.pointField.name, resolution)
  }
  return resolution
}

function refuse(args: HookArgs, config: GeoCodingFieldConfig, message: string): never {
  const path = [...(args.path ?? [])]
  path[path.length - 1] = config.pointField.name
  throw new ValidationError({
    collection: args.collection?.slug,
    errors: [{ message, path: path.join('.') }],
    global: args.global?.slug,
    req: args.req,
  })
}

/**
 * beforeChange hook of the point field: writes the geocoded point, refuses the save when an
 * explicit address fails, and enforces `required` for fields with the `address` option (whose
 * point Payload must not require before the hook had a chance to fill it).
 */
export const createPointBeforeChangeHook =
  (config: GeoCodingFieldConfig): FieldHook =>
  async (args) => {
    const resolution = await resolveOnce(args, config)
    if (resolution.error && resolution.fatal) {
      refuse(args, config, resolution.error)
    }
    const value = resolution.point === undefined ? args.value : resolution.point

    const stored =
      value === undefined ? asRecord(args.previousSiblingDoc)[config.pointField.name] : value
    if (
      config.address &&
      config.pointField.required &&
      asPoint(stored) === null &&
      !isDraftSave(args) &&
      args.req.locale !== 'all'
    ) {
      refuse(
        args,
        config,
        resolution.error ??
          `${config.pointField.name} is required: set the coordinates, or complete the address so they can be geocoded.`,
      )
    }
    return value
  }

/**
 * beforeChange hook of the meta field: writes the geocoded metadata, and clears metadata that
 * describes a point the caller replaced without sending a new place.
 */
export const createMetaBeforeChangeHook =
  (config: GeoCodingFieldConfig): FieldHook =>
  async (args) => {
    const resolution = await resolveOnce(args, config)
    if (resolution.meta !== undefined) {
      return resolution.meta
    }

    const names = fieldNames(config.pointField.name)
    const siblingData = asRecord(args.siblingData)
    const previous = asRecord(args.previousSiblingDoc)
    const incomingPoint = siblingData[names.point]
    const pointReplaced =
      incomingPoint !== undefined &&
      !samePoint(asPoint(incomingPoint), asPoint(previous[names.point]))
    const metaUnchanged =
      args.value === undefined ||
      JSON.stringify(args.value) === JSON.stringify(previous[names.meta])
    return pointReplaced && metaUnchanged && previous[names.meta] ? null : args.value
  }

/**
 * beforeChange hook of the address field: the address is an instruction, not content, so it is
 * never stored (inside a Lexical block it would otherwise be geocoded again on every save).
 */
export const createAddressBeforeChangeHook =
  (config: GeoCodingFieldConfig): FieldHook =>
  async (args) => {
    await resolveOnce(args, config)
    return null
  }

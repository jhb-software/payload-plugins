import type { BasePayload } from 'payload'

import type { LocationMeta } from '../types/LocationMeta.js'

import { META_SUFFIX } from '../constants.js'

const LEGACY_SUFFIX = '_googlePlacesData'

type LegacyGeoData = {
  label?: unknown
  value?: {
    description?: unknown
    place_id?: unknown
    structured_formatting?: { main_text?: unknown }
    types?: unknown
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Converts one value stored by 0.2.x (react-google-places-autocomplete) to the 0.3 meta shape. */
export function toLocationMeta(legacy: unknown): LocationMeta | null {
  const value = (legacy as LegacyGeoData | null)?.value
  const placeId = text(value?.place_id)
  if (!placeId) {
    return null
  }
  const formattedAddress = text(value?.description) ?? text((legacy as LegacyGeoData).label) ?? ''
  return {
    name: text(value?.structured_formatting?.main_text) ?? formattedAddress,
    formattedAddress,
    placeId,
    types: Array.isArray(value?.types)
      ? value.types.filter((type): type is string => typeof type === 'string')
      : [],
  }
}

type Coordinates = [number, number]

/** The coordinates of a point as stored (GeoJSON) or as the API returns it (`[lng, lat]`). */
function coordinatesOf(point: unknown): Coordinates | undefined {
  const coordinates = Array.isArray(point)
    ? point
    : (point as { coordinates?: unknown } | null)?.coordinates
  return Array.isArray(coordinates) &&
    coordinates.length === 2 &&
    coordinates.every((n) => typeof n === 'number')
    ? (coordinates as Coordinates)
    : undefined
}

/** The point per locale when the point is localized, i.e. stored as `{ [locale]: point }`. */
function pointsByLocale(point: unknown): Record<string, unknown> | undefined {
  if (!point || typeof point !== 'object' || Array.isArray(point) || 'coordinates' in point) {
    return undefined
  }
  const entries = Object.values(point)
  return entries.length > 0 && entries.every((p) => p == null || coordinatesOf(p))
    ? (point as Record<string, unknown>)
    : undefined
}

/**
 * The 0.3 meta for one legacy value. 0.2.x stored one place for all locales, while 0.3 localizes
 * the meta along with the point: a localized point gets the place in each locale that has the
 * point, unless the locales hold different points, when it is unknown which one the place
 * describes. A meta written after the 0.3 deploy is kept.
 */
function upgradedMeta(container: Record<string, unknown>, legacyKey: string, existing: unknown) {
  const meta = toLocationMeta(container[legacyKey])
  const byLocale = pointsByLocale(container[legacyKey.slice(0, -LEGACY_SUFFIX.length)])
  if (!byLocale) {
    return existing ?? meta
  }
  const located = Object.entries(byLocale).filter(([, point]) => coordinatesOf(point))
  const places = new Set(located.map(([, point]) => JSON.stringify(coordinatesOf(point))))
  const upgraded: Record<string, unknown> = { ...(existing as null | Record<string, unknown>) }
  if (meta && places.size === 1) {
    for (const [locale] of located) {
      upgraded[locale] ??= meta
    }
  }
  return Object.keys(upgraded).length > 0 ? upgraded : null
}

/**
 * Returns a copy of a stored document (or any nested value) with every `{name}_googlePlacesData`
 * key, at any depth (groups, arrays, blocks, Lexical blocks, versions), replaced by `{name}_meta`
 * in the 0.3 shape. Returns the same reference when nothing changed.
 */
export function upgradeLegacyGeoData<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item: unknown) => {
      const upgraded = upgradeLegacyGeoData(item)
      changed ||= upgraded !== item
      return upgraded
    })
    return (changed ? next : value) as T
  }
  if (!value || typeof value !== 'object' || value instanceof Date) {
    return value
  }
  let changed = false
  const next: Record<string, unknown> = {}
  const legacyKeys: string[] = []
  for (const [key, child] of Object.entries(value)) {
    if (key.endsWith(LEGACY_SUFFIX)) {
      legacyKeys.push(key)
      continue
    }
    const upgraded = upgradeLegacyGeoData(child)
    changed ||= upgraded !== child
    // defineProperty keeps a stored "__proto__" key as data instead of setting the prototype.
    Object.defineProperty(next, key, {
      configurable: true,
      enumerable: true,
      value: upgraded,
      writable: true,
    })
  }
  // After the other keys, so an empty `_meta` (saved before the migration ran) is filled in.
  for (const key of legacyKeys) {
    changed = true
    const metaKey = key.slice(0, -LEGACY_SUFFIX.length) + META_SUFFIX
    next[metaKey] = upgradedMeta(value as Record<string, unknown>, key, next[metaKey])
  }
  return (changed ? next : value) as T
}

type NativeCollection = {
  find: (filter: object) => AsyncIterable<Record<string, unknown>>
  updateOne: (filter: object, update: object) => Promise<unknown>
}

function nativeCollections(db: unknown): NativeCollection[] {
  const adapter = db as {
    collections?: Record<string, { collection?: NativeCollection }>
    globals?: { collection?: NativeCollection }
    name?: string
    versions?: Record<string, { collection?: NativeCollection }>
  }
  if (adapter.name !== 'mongoose') {
    throw new Error(
      'migrateGeocodingDataToV03 supports MongoDB only. On Postgres or SQLite, write a Payload migration that renames each `*_google_places_data` column to `*_meta` and converts the JSON with upgradeLegacyGeoData before the old columns are dropped.',
    )
  }
  return [
    ...Object.values(adapter.collections ?? {}),
    ...Object.values(adapter.versions ?? {}),
    adapter.globals,
  ]
    .map((model) => model?.collection)
    .filter((collection): collection is NativeCollection => Boolean(collection))
}

/**
 * Upgrades every document, version and global stored by plugin 0.2.x to the 0.3 meta shape, in
 * place, on MongoDB. Reads the raw documents, so it works after the config no longer declares the
 * `_googlePlacesData` fields. Safe to run twice.
 *
 * @example
 * // src/migrations/20260101_geocoding_v03.ts
 * export async function up({ payload }: MigrateUpArgs) {
 *   await migrateGeocodingDataToV03(payload)
 * }
 */
export async function migrateGeocodingDataToV03(
  payload: BasePayload,
): Promise<{ migrated: number }> {
  let migrated = 0
  for (const collection of nativeCollections(payload.db)) {
    for await (const doc of collection.find({})) {
      const upgraded = upgradeLegacyGeoData(doc)
      if (upgraded === doc) {
        continue
      }
      const set: Record<string, unknown> = {}
      const unset: Record<string, ''> = {}
      for (const [key, value] of Object.entries(upgraded)) {
        if (value !== doc[key]) {
          set[key] = value
        }
      }
      for (const key of Object.keys(doc)) {
        if (!(key in upgraded)) {
          unset[key] = ''
        }
      }
      await collection.updateOne(
        { _id: doc._id },
        {
          ...(Object.keys(set).length > 0 && { $set: set }),
          ...(Object.keys(unset).length > 0 && { $unset: unset }),
        },
      )
      migrated++
    }
  }
  return { migrated }
}

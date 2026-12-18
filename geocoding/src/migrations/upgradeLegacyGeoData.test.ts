import { describe, expect, test } from 'vitest'

import { upgradeLegacyGeoData } from './upgradeLegacyGeoData.js'

const legacy = {
  label: 'Brandenburger Tor, Pariser Platz, Berlin, Germany',
  value: {
    description: 'Brandenburger Tor, Pariser Platz, Berlin, Germany',
    place_id: 'ChIJiQnyVcZRqEcRY0xnhE77uyY',
    structured_formatting: { main_text: 'Brandenburger Tor' },
    types: ['tourist_attraction'],
  },
}

const meta = {
  name: 'Brandenburger Tor',
  formattedAddress: 'Brandenburger Tor, Pariser Platz, Berlin, Germany',
  placeId: 'ChIJiQnyVcZRqEcRY0xnhE77uyY',
  types: ['tourist_attraction'],
}

describe('upgradeLegacyGeoData', () => {
  test('renames and converts geodata in array rows, groups and version wrappers', () => {
    const stored = {
      title: 'Author',
      version: {
        travelMap: {
          markers: [{ geoLocation: [13.37, 52.51], geoLocation_googlePlacesData: legacy }],
        },
      },
    }

    expect(upgradeLegacyGeoData(stored)).toEqual({
      title: 'Author',
      version: {
        travelMap: { markers: [{ geoLocation: [13.37, 52.51], geoLocation_meta: meta }] },
      },
    })
  })

  test('drops geodata without a place id instead of storing an invalid meta', () => {
    expect(upgradeLegacyGeoData({ geoLocation_googlePlacesData: { label: 'x' } })).toEqual({
      geoLocation_meta: null,
    })
  })

  test('converts geodata next to an empty meta written after the 0.3 deploy', () => {
    expect(
      upgradeLegacyGeoData({ geoLocation_googlePlacesData: legacy, geoLocation_meta: null }),
    ).toEqual({ geoLocation_meta: meta })
  })

  describe('a localized point', () => {
    const at = (lng: number, lat: number) => ({ type: 'Point', coordinates: [lng, lat] })

    test('stores the place in every locale whose point it describes', () => {
      const geoLocation = { de: at(13.37, 52.51), en: at(13.37, 52.51) }

      expect(upgradeLegacyGeoData({ geoLocation, geoLocation_googlePlacesData: legacy })).toEqual({
        geoLocation,
        geoLocation_meta: { de: meta, en: meta },
      })
    })

    test('leaves locales without a point without a place', () => {
      const geoLocation = { de: at(13.37, 52.51), en: null }

      expect(upgradeLegacyGeoData({ geoLocation, geoLocation_googlePlacesData: legacy })).toEqual({
        geoLocation,
        geoLocation_meta: { de: meta },
      })
    })

    test('stores no place when the locales point to different places, since 0.2 kept only one', () => {
      const geoLocation = { de: at(13.37, 52.51), en: at(11.57, 48.13) }

      expect(upgradeLegacyGeoData({ geoLocation, geoLocation_googlePlacesData: legacy })).toEqual({
        geoLocation,
        geoLocation_meta: null,
      })
    })

    test('reads points in the API shape too, for hand-written SQL migrations', () => {
      const geoLocation = { de: [13.37, 52.51], en: [13.37, 52.51] }

      expect(upgradeLegacyGeoData({ geoLocation, geoLocation_googlePlacesData: legacy })).toEqual({
        geoLocation,
        geoLocation_meta: { de: meta, en: meta },
      })
    })

    test('keeps a place a locale received after the 0.3 deploy', () => {
      const geoLocation = { de: at(13.37, 52.51), en: at(13.37, 52.51) }
      const newer = { ...meta, name: 'Newer' }

      expect(
        upgradeLegacyGeoData({
          geoLocation,
          geoLocation_googlePlacesData: legacy,
          geoLocation_meta: { en: newer },
        }),
      ).toEqual({ geoLocation, geoLocation_meta: { de: meta, en: newer } })
    })
  })

  test('keeps a stored "__proto__" key of user JSON next to converted geodata', () => {
    const stored = JSON.parse('{"__proto__": {"x": 1}, "n_googlePlacesData": null}')

    const upgraded = upgradeLegacyGeoData(stored)

    expect(Object.keys(upgraded)).toEqual(['__proto__', 'n_meta'])
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })

  test('leaves already upgraded documents untouched', () => {
    const upgraded = { geoLocation_meta: meta, list: [{ a: 1 }] }
    expect(upgradeLegacyGeoData(upgraded)).toBe(upgraded)
  })
})

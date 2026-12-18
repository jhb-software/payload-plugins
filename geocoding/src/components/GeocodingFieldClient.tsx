'use client'
/// <reference types="google.maps" />
import type { FieldBaseClient } from 'payload'

import { FieldError, FieldLabel, ReactSelect, useDebounce, useField } from '@payloadcms/ui'
import { useEffect, useRef, useState } from 'react'

import type { LocationMeta } from '../types/LocationMeta.js'

import { META_SUFFIX } from '../constants.js'
import { loadGoogleMapsPlaces } from './loadGoogleMapsPlaces.js'

type SelectOption = { label: string; value: string }

interface GeocodingFieldComponentProps {
  field: Pick<FieldBaseClient, 'label' | 'required'>
  /** Without a key the field shows the stored place read-only instead of the address search. */
  googleMapsApiKey?: string
  path: string
}

function toSelectOption(meta: LocationMeta): SelectOption {
  const label =
    meta.name && meta.formattedAddress && !meta.formattedAddress.startsWith(meta.name)
      ? `${meta.name}, ${meta.formattedAddress}`
      : meta.formattedAddress || meta.name
  return { label, value: meta.placeId }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const GeocodingFieldClient = ({
  field,
  googleMapsApiKey,
  path,
}: GeocodingFieldComponentProps) => {
  const pointFieldPath = path.endsWith(META_SUFFIX) ? path.slice(0, -META_SUFFIX.length) : path

  const { setValue: setLocationMeta, value: locationMeta } = useField<LocationMeta | null>({
    path,
  })
  const { setValue: setPoint } = useField<Array<number>>({ path: pointFieldPath })

  const [input, setInput] = useState('')
  const query = useDebounce(input, 300)
  const [options, setOptions] = useState<SelectOption[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<null | string>(null)
  // Loading Google Maps failed: nothing can be searched until the page reloads.
  const [loadError, setLoadError] = useState<null | string>(null)
  // One autocomplete session: its searches and the details of the picked place are billed once.
  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null)
  // The predictions of the latest search: `toPlace()` carries the session token to the details.
  const predictionsRef = useRef(new Map<string, google.maps.places.PlacePrediction>())
  // Only the latest pick may set the field: place details can resolve out of order.
  const pickRef = useRef(0)

  useEffect(() => {
    if (!googleMapsApiKey) {
      return
    }
    let cancelled = false
    loadGoogleMapsPlaces(googleMapsApiKey).catch((e) => {
      if (!cancelled) {
        setLoadError(e instanceof Error ? e.message : 'Failed to load Google Maps')
      }
    })
    return () => {
      cancelled = true
    }
  }, [googleMapsApiKey])

  useEffect(() => {
    if (!googleMapsApiKey || query.length < 2) {
      setOptions([])
      setIsLoading(false)
      return
    }
    // Only the latest search may set the options: searches can resolve out of order.
    let stale = false
    setIsLoading(true)
    setError(null)
    void (async () => {
      try {
        await loadGoogleMapsPlaces(googleMapsApiKey)
        sessionTokenRef.current ??= new google.maps.places.AutocompleteSessionToken()
        const { suggestions } =
          await google.maps.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input: query,
            sessionToken: sessionTokenRef.current,
          })
        if (stale) {
          return
        }
        const predictions = suggestions.flatMap((s) =>
          s.placePrediction ? [s.placePrediction] : [],
        )
        predictionsRef.current = new Map(predictions.map((p) => [p.placeId, p]))
        setOptions(predictions.map((p) => ({ label: p.text.text, value: p.placeId })))
      } catch (e) {
        if (!stale) {
          setOptions([])
          // E.g. the Places API (New) is not enabled for the key: say so instead of "No options".
          setError(`Address search failed: ${errorText(e)}`)
        }
      } finally {
        if (!stale) {
          setIsLoading(false)
        }
      }
    })()
    return () => {
      stale = true
    }
  }, [googleMapsApiKey, query])

  const handleChange = (option: null | SelectOption) => {
    const pick = ++pickRef.current
    if (!option) {
      setPoint(null)
      setLocationMeta(null)
      return
    }

    const placeId = option.value
    const place =
      predictionsRef.current.get(placeId)?.toPlace() ??
      new google.maps.places.Place({ id: placeId })
    // The details call ends the session: the next search starts a new one.
    sessionTokenRef.current = null
    setError(null)
    place
      .fetchFields({ fields: ['displayName', 'formattedAddress', 'location', 'types'] })
      .then(({ place }) => {
        if (pick !== pickRef.current || !place.location) {
          return
        }
        setPoint([place.location.lng(), place.location.lat()])
        const formattedAddress = place.formattedAddress ?? place.displayName ?? ''
        setLocationMeta({
          name: place.displayName ?? formattedAddress,
          formattedAddress,
          placeId,
          types: place.types ?? [],
        })
      })
      .catch((e) => {
        if (pick === pickRef.current) {
          setError(`Could not load the selected place, pick it again: ${errorText(e)}`)
        }
      })
  }

  return (
    <div style={{ width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <FieldLabel label={field.label} path={path} required={field.required} />
        <FieldError path={path} />
      </div>
      {!googleMapsApiKey ? (
        <div>{locationMeta ? toSelectOption(locationMeta).label : '-'}</div>
      ) : loadError ? (
        <div style={{ color: 'var(--theme-error-500)' }}>{loadError}</div>
      ) : (
        <ReactSelect
          filterOption={() => true}
          isClearable
          isLoading={isLoading}
          isSearchable
          onChange={(val) => handleChange(val as null | SelectOption)}
          onInputChange={setInput}
          options={options}
          placeholder="Search for a place..."
          value={locationMeta ? toSelectOption(locationMeta) : undefined}
        />
      )}
      {error && !loadError && (
        <div style={{ color: 'var(--theme-error-500)', marginTop: 'calc(var(--base) / 4)' }}>
          {error}
        </div>
      )}
    </div>
  )
}

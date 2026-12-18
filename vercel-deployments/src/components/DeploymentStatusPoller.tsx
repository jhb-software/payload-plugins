'use client'

import { useConfig } from '@payloadcms/ui'
import { useRouter } from 'next/navigation.js'
import React, { createContext, use, useCallback, useEffect, useRef, useState } from 'react'

import type { DeploymentsInfo } from '../endpoints/getDeployments.js'
import type { VercelDeployment } from '../utilities/vercelApiClient.js'

import { PLUGIN_SLUG } from '../constants.js'

const IDLE_INTERVAL = 2 * 60 * 1000 // 2 minutes
const ACTIVE_INTERVAL = 5 * 1000 // 5 seconds

/** States of a deployment that is still on its way to a final state. */
const IN_PROGRESS_STATES: ReadonlySet<string> = new Set<VercelDeployment['status']>([
  'BUILDING',
  'INITIALIZING',
  'QUEUED',
])

type PollerContextValue = {
  /** Notify the poller that a build was triggered with the given deployment ID */
  notifyBuildTriggered: (deploymentId: string) => void
}

const PollerContext = createContext<PollerContextValue>({
  notifyBuildTriggered: () => {},
})

export const useDeploymentPoller = () => use(PollerContext)

/**
 * Client component that polls deployment status in the background.
 * - Idle mode: polls every 2 minutes to detect external deployments
 * - Active mode: polls every 5 seconds when a build is in progress
 */
export const DeploymentStatusPoller: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const router = useRouter()
  const {
    config: {
      routes: { api: apiRoute },
      serverURL,
    },
  } = useConfig()
  const deploymentsEndpoint = `${serverURL ?? ''}${apiRoute}/${PLUGIN_SLUG}`
  const intervalRef = useRef<null | ReturnType<typeof setInterval>>(null)
  const activeDeploymentIdRef = useRef<null | string>(null)
  const [isBuilding, setIsBuilding] = useState(false)
  const lastResponseRef = useRef<null | string>(null)

  const clearPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [])

  const startPolling = useCallback(
    (interval: number, pollFn: () => Promise<void>) => {
      clearPolling()
      // Run immediately, then on interval
      void pollFn()
      intervalRef.current = setInterval(() => {
        void pollFn()
      }, interval)
    },
    [clearPolling],
  )

  // Poll a specific deployment by ID (active build mode)
  const pollActiveDeployment = useCallback(async () => {
    const deploymentId = activeDeploymentIdRef.current
    if (!deploymentId) {
      return
    }

    try {
      const res = await fetch(`${deploymentsEndpoint}?id=${encodeURIComponent(deploymentId)}`, {
        credentials: 'include',
      })
      if (!res.ok) {
        return
      }

      const responseText = await res.text()
      const deployment: { id: string; status: VercelDeployment['status'] } =
        JSON.parse(responseText)

      if (typeof deployment.status === 'string' && !IN_PROGRESS_STATES.has(deployment.status)) {
        // Build reached a final state (ready, failed, canceled, blocked, …) — switch back
        // to idle polling
        activeDeploymentIdRef.current = null
        setIsBuilding(false)
      }

      if (lastResponseRef.current !== responseText) {
        lastResponseRef.current = responseText
        router.refresh()
      }
    } catch {
      // Silently ignore polling errors
    }
  }, [router, deploymentsEndpoint])

  // Poll the list endpoint to detect any in-progress deployments (idle mode)
  const pollDeploymentsList = useCallback(async () => {
    try {
      const res = await fetch(deploymentsEndpoint, { credentials: 'include' })
      if (!res.ok) {
        return
      }

      const responseText = await res.text()
      const data: DeploymentsInfo = JSON.parse(responseText)

      // Detect if there's an active build we should track
      if (
        data.latestDeployment &&
        data.latestDeployment.uid !== data.lastReadyDeployment?.uid &&
        IN_PROGRESS_STATES.has(data.latestDeployment.status)
      ) {
        // External build detected — switch to active polling
        activeDeploymentIdRef.current = data.latestDeployment.uid
        lastResponseRef.current = responseText
        setIsBuilding(true)
        return
      }

      if (lastResponseRef.current !== responseText) {
        // The server component already rendered with this exact data on the
        // initial load, so refreshing on the first poll would just re-suspend
        // the Suspense boundary and flash the skeleton again (twice under
        // StrictMode's double-invoked effect). Seed the cache instead; only
        // refresh once a later poll observes a real change.
        const isFirstPoll = lastResponseRef.current === null
        lastResponseRef.current = responseText
        if (!isFirstPoll) {
          router.refresh()
        }
      }
    } catch {
      // Silently ignore polling errors
    }
  }, [router, deploymentsEndpoint])

  // Switch between idle and active polling based on build state
  useEffect(() => {
    if (isBuilding) {
      startPolling(ACTIVE_INTERVAL, pollActiveDeployment)
    } else {
      startPolling(IDLE_INTERVAL, pollDeploymentsList)
    }

    return clearPolling
  }, [isBuilding, startPolling, pollActiveDeployment, pollDeploymentsList, clearPolling])

  const notifyBuildTriggered = useCallback((deploymentId: string) => {
    activeDeploymentIdRef.current = deploymentId
    setIsBuilding(true)
  }, [])

  return <PollerContext value={{ notifyBuildTriggered }}>{children}</PollerContext>
}

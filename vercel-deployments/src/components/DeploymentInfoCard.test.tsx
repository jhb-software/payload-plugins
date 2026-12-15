import type { I18nClient } from '@payloadcms/translations'

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { VercelDeploymentsPluginConfig } from '../types.js'

import { translations } from '../translations/index.js'

// Both pull in CSS that vitest can't load.
vi.mock('@payloadcms/ui', () => ({ useConfig: () => ({ config: {} }) }))
vi.mock('@payloadcms/ui/elements/Pill', () => ({
  Pill: ({ children }: { children: React.ReactNode }) => children,
}))

const { default: DeploymentInfo } = await import('./DeploymentInfoCard.js')

/** Translates with the plugin's bundled English strings. */
const i18n = {
  language: 'en',
  t: (key: string) => {
    const [namespace, name] = key.split(':')
    const group = translations.en[namespace] as Record<string, string>
    return group[name] ?? key
  },
} as unknown as I18nClient

const pluginConfig: VercelDeploymentsPluginConfig = {
  deploymentTarget: { projectId: undefined },
  vercel: { apiToken: 'token' },
}

/** Answers the Vercel deployments list request with the given production deployments. */
const stubVercelDeployments = (deployments: Array<{ state: string; uid: string }>) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        Response.json({
          deployments: deployments.map((deployment, index) => ({
            ...deployment,
            id: deployment.uid,
            name: 'website',
            created: Date.UTC(2026, 11, 15 - index),
            inspectorUrl: null,
            status: deployment.state,
          })),
          pagination: { count: deployments.length },
        }),
      ),
    ),
  )
}

const projectTarget = { projectId: 'prj_acme' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DeploymentInfo', () => {
  it('shows a translated label for a latest deployment that Vercel blocked', async () => {
    stubVercelDeployments([
      { state: 'BLOCKED', uid: 'dpl_blocked' },
      { state: 'READY', uid: 'dpl_ready' },
    ])

    const html = renderToStaticMarkup(
      await DeploymentInfo({ i18n, pluginConfig, target: projectTarget }),
    )

    expect(html).toContain('Blocked')
    expect(html).not.toContain('vercel-dashboard:')
  })

  it('shows an unknown status label instead of a raw translation key for a status the plugin does not know', async () => {
    stubVercelDeployments([
      { state: 'SOME_FUTURE_STATE', uid: 'dpl_future' },
      { state: 'READY', uid: 'dpl_ready' },
    ])

    const html = renderToStaticMarkup(
      await DeploymentInfo({ i18n, pluginConfig, target: projectTarget }),
    )

    expect(html).toContain('Unknown Status')
    expect(html).not.toContain('vercel-dashboard:')
  })

  it('shows a translated hint when the request has no deployment target', async () => {
    const html = renderToStaticMarkup(
      await DeploymentInfo({ i18n, pluginConfig, target: { projectId: undefined } }),
    )

    expect(html).toContain('No Vercel project selected.')
  })
})

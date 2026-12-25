import assert from 'node:assert/strict'
import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { test } from 'vitest'

import RichTextLexical from '../src/RichTextLexical.astro'
import type { LexicalNode } from '../src/types.ts'

test('applies the link resolver and heading slugs inside header and body cells', async () => {
  const cell = (headerState: number) => ({
    type: 'tablecell',
    version: 1,
    headerState,
    children: [
      { type: 'heading', version: 1, tag: 'h2', children: [{ type: 'text', text: 'Title' }] },
      {
        type: 'link',
        version: 1,
        fields: { linkType: 'internal', doc: { relationTo: 'posts', value: { id: 1, slug: 'a' } } },
        children: [{ type: 'text', text: 'post' }],
      },
    ],
  })
  const table = {
    type: 'table',
    version: 1,
    children: [
      { type: 'tablerow', version: 1, children: [cell(1)] },
      { type: 'tablerow', version: 1, children: [cell(0)] },
    ],
  }

  const container = await AstroContainer.create()
  const html = await container.renderToString(RichTextLexical, {
    props: {
      nodes: [table] as unknown as LexicalNode[],
      slugifyHeadingId: (text: string) => `custom-${text}`,
      resolveInternalLink: (doc: Record<string, unknown>) => `/blog/${doc.slug}`,
    },
  })

  assert.match(html, /<thead/)
  assert.equal(html.match(/id="custom-Title"/g)?.length, 2)
  assert.equal(html.match(/href="\/blog\/a"/g)?.length, 2)
})

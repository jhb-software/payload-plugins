import assert from 'node:assert/strict'
import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { describe, test } from 'vitest'

import RichTextLexical from '../src/RichTextLexical.astro'
import type { LexicalNode } from '../src/types.ts'

async function render(...nodes: unknown[]): Promise<string> {
  const container = await AstroContainer.create()
  return container.renderToString(RichTextLexical, { props: { nodes: nodes as LexicalNode[] } })
}

const text = (value: string, extra = {}) => ({ type: 'text', version: 1, text: value, ...extra })

const customLink = (url: string) => ({
  type: 'link',
  version: 1,
  fields: { linkType: 'custom', url, newTab: false },
  children: [text('click')],
})

test('escapes HTML in styled text while keeping the style', async () => {
  const html = await render(text('<img src=x onerror="alert(1)">', { style: 'color:red' }))

  assert.doesNotMatch(html, /<img/)
  assert.match(html, /<span style="color:red"[^>]*>&lt;img src=x onerror=/)
})

// Astro 5 skips escaping for attribute values that contain `&` and parse as an http(s) URL.
test('keeps quotes in link URLs and styles inside their attribute', async () => {
  const payload = 'https://example.com/?&"><svg/onload=alert(1)>'
  const html = await render(customLink(payload), text('styled', { style: payload }))

  assert.doesNotMatch(html, /"><svg/)
})

test('ignores a paragraph alignment that carries extra CSS declarations', async () => {
  const paragraph = (format: string) => ({
    type: 'paragraph',
    version: 1,
    format,
    children: [text('hi')],
  })

  assert.match(await render(paragraph('center')), /text-align:center/)
  assert.doesNotMatch(await render(paragraph('left;position:fixed;inset:0')), /position|text-align/)
})

test.each([
  [2, 'text-indent:3rem'],
  [-9, undefined],
  [1000000, 'text-indent:30rem'],
  ['2', undefined],
])(
  'limits a paragraph indent of %j to the range an editor can produce',
  async (indent, expected) => {
    const html = await render({ type: 'paragraph', version: 1, indent, children: [text('hi')] })

    assert.equal(html.match(/text-indent:[^;"]+/)?.[0], expected)
  },
)

describe('inline styles', () => {
  test.each([
    'color: rgb(255 0 0 / 50%)',
    'background-color: #ff0',
    'font-weight: 700',
    'text-decoration: underline',
    'text-decoration: line-through dotted #f00',
  ])('keeps the text style %j', async (style) => {
    const html = await render(text('hi', { style }))

    assert.ok(html.replaceAll(' ', '').includes(`style="${style.replaceAll(' ', '')}"`), html)
  })

  test.each([
    'position:fixed;inset:0;z-index:9999',
    'background:url(https://evil.test/x)',
    'background:url(//evil.test/x)',
    'text-decoration:line-through 9999px white',
    'text-decoration:underline calc(100vh) red',
    'background-image:u\\72l(https://evil.test/x)',
    'font-size:9999px',
    'color:red/*',
    'color:\\72 ed',
    '--x:1',
  ])('drops the unsafe text style %j but keeps the declarations around it', async (style) => {
    const html = await render(text('hi', { style: `font-style:italic;${style};color:blue` }))

    assert.match(html, /<span style="font-style:italic;color:blue"[^>]*>hi<\/span>/)
  })

  test('ignores a text style that is not a string', async () => {
    const html = await render(text('hi', { style: { position: 'fixed' } }))

    assert.doesNotMatch(html, /position/)
  })

  test('ignores a style on a link', async () => {
    const link = { ...customLink('https://example.com'), style: 'position:fixed;color:red' }

    assert.doesNotMatch(await render(link), /style=/)
  })
})

describe('link URLs', () => {
  test.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' \u0001javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'whatsapp://send?phone=1',
  ])('renders only the text of a custom link with the unsupported URL %j', async (url) => {
    assert.equal((await render(customLink(url))).trim(), 'click')
  })

  test.each([
    'https://payloadcms.com',
    'http://localhost:3000',
    'mailto:a@example.com',
    'tel:+491234',
    'sms:+491234',
    '/about',
  ])('renders a custom link to %s', async (url) => {
    assert.ok((await render(customLink(url))).includes(`href="${url}"`))
  })

  test('renders only the text of an internal link whose document path is a script URL', async () => {
    const link = {
      type: 'link',
      version: 1,
      fields: {
        linkType: 'internal',
        doc: { relationTo: 'pages', value: { id: 1, path: 'javascript:alert(1)' } },
      },
      children: [text('click')],
    }

    assert.equal((await render(link)).trim(), 'click')
  })
})

describe('element names', () => {
  test.each(['script', 'img src=x onerror=alert(1)'])(
    'rejects a heading with the tag %j',
    async (tag) => {
      const heading = { type: 'heading', version: 1, tag, children: [text('alert(1)')] }

      await assert.rejects(render(heading), /invalid heading tag/)
    },
  )

  test.each(['script', 'img src=x onerror=alert(1)'])(
    'rejects a list with the tag %j',
    async (tag) => {
      const list = {
        type: 'list',
        version: 1,
        tag,
        children: [{ type: 'listitem', version: 1, children: [text('alert(1)')] }],
      }

      await assert.rejects(render(list), /invalid list tag/)
    },
  )
})

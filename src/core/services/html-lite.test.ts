// html-lite (the DOM-free reader the link preview function uses) against the browser's DOMParser
// (jsdom here): on every shop page fixture, metadataFromHtml must give the same answer.

import { describe, expect, it } from 'vitest'
import { metadataFromHtml } from './page-metadata.ts'
import { decodeEntities, parseHtmlLite } from './html-lite.ts'
import * as pages from '../testing/page-fixtures.ts'

describe('html-lite reads shop pages exactly as DOMParser does', () => {
  const url = 'https://shop.example.com/p/1'
  const fixtures = Object.entries(pages as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')
  it.each(fixtures)('%s', (_name, html) => {
    expect(metadataFromHtml(html, url, parseHtmlLite)).toEqual(metadataFromHtml(html, url))
  })

  it('handles comments, raw text, entities, unquoted and repeated attributes', () => {
    const html = `<!doctype html><html><head><!-- <meta property="og:title" content="Comment"> -->
      <script>var s = '<meta property="og:title" content="Script">'</script>
      <title>Tom &amp; Jerry &#8211; Set</title>
      <meta property=og:image content=https://img.example.com/a.jpg>
      <meta property="og:title" content="First" property="ignored">
    </head></html>`
    expect(metadataFromHtml(html, url, parseHtmlLite)).toEqual(metadataFromHtml(html, url))
    expect(decodeEntities('&lt;&#x41;&#66;&unknown;&amp')).toBe('<AB&unknown;&')
  })

  it('stays bounded on a hostile page', () => {
    const many = '<meta name="x" content="y">'.repeat(30_000)
    const doc = parseHtmlLite(many)
    expect(doc.querySelectorAll('meta[name]').length).toBe(20_000)
    expect(parseHtmlLite('<meta content="unterminated').querySelectorAll('meta[content]').length).toBe(0)
  })
})


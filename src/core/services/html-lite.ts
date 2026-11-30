// A small, inert HTML reader for places without DOMParser (the site's link preview function on
// Vercel). It is not a browser parser: it finds elements and their attributes, and the text of
// <script>, <style>, <title> and <textarea>, and answers exactly the selectors that
// `metadataFromHtml` (page-metadata.ts) asks, so the function and the app read a page the same way.
// Nothing runs and nothing loads; the input is hostile and bounded (`PAGE_MAX_BYTES`, an element
// cap). Unit tests compare its answers with DOMParser's on the shop page fixtures.

const MAX_ELEMENTS = 20_000
const RAW_TEXT = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'noembed', 'noframes', 'iframe', 'plaintext'])
/** Raw text elements whose text is decoded for character references (RCDATA). */
const RCDATA = new Set(['title', 'textarea'])

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  times: '×',
  middot: '·',
  bull: '•',
}

/** Decodes character references (`&amp;`, `&#39;`, `&#x27;` and common names). Unknown ones stay as they are. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});?/g, (m, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�'
      return String.fromCodePoint(code)
    }
    const named = NAMED[body] ?? NAMED[body.toLowerCase()]
    return named ?? m
  })
}

class LiteElement {
  readonly tagName: string
  private readonly attrs: Map<string, string>
  textContent: string
  constructor(tag: string, attrs: Map<string, string>, text: string) {
    this.tagName = tag
    this.attrs = attrs
    this.textContent = text
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase())
  }
}

/** `tag`, `tag[attr]` or `tag[attr="value"]`: the selector forms page-metadata.ts uses. */
function matcher(selector: string): (el: LiteElement) => boolean {
  const m = /^([a-z][a-z0-9-]*)(?:\[([a-z-]+)(?:="([^"]*)")?\])?$/i.exec(selector.trim())
  if (!m) return () => false
  const tag = (m[1] ?? '').toLowerCase()
  const attr = m[2]?.toLowerCase()
  const value = m[3]
  return (el) => el.tagName === tag && (attr === undefined || (el.hasAttribute(attr) && (value === undefined || el.getAttribute(attr) === value)))
}

class LiteDocument {
  private readonly elements: LiteElement[]
  constructor(elements: LiteElement[]) {
    this.elements = elements
  }
  querySelectorAll(selector: string): LiteElement[] {
    const test = matcher(selector)
    return this.elements.filter(test)
  }
  querySelector(selector: string): LiteElement | null {
    const test = matcher(selector)
    return this.elements.find(test) ?? null
  }
}

function readAttributes(src: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const name = (m[1] ?? '').toLowerCase()
    if (!name || attrs.has(name)) continue // the first of a repeated attribute wins, as in browsers
    attrs.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''))
  }
  return attrs
}

/** Finds where an attribute list ends (`>` outside quotes); -1 when it never does. */
function tagEnd(html: string, from: number): number {
  let quote = ''
  for (let i = from; i < html.length; i++) {
    const c = html[i]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  return -1
}

/** Parses HTML into an inert document that answers `querySelector` and `querySelectorAll` for simple selectors. */
export function parseHtmlLite(html: string): Document {
  const elements: LiteElement[] = []
  const lower = html.toLowerCase()
  let i = 0
  while (i < html.length && elements.length < MAX_ELEMENTS) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? html.length : end + 3
      continue
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt + 2)
      i = end < 0 ? html.length : end + 1
      continue
    }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2)
      i = end < 0 ? html.length : end + 1
      continue
    }
    const nameMatch = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(lt + 1, lt + 65))
    if (!nameMatch) {
      i = lt + 1
      continue
    }
    const tag = nameMatch[0].toLowerCase()
    const attrStart = lt + 1 + nameMatch[0].length
    const end = tagEnd(html, attrStart)
    if (end < 0) break
    const attrs = readAttributes(html.slice(attrStart, end).replace(/\/\s*$/, ''))
    let text = ''
    i = end + 1
    if (RAW_TEXT.has(tag)) {
      const close = lower.indexOf(`</${tag}`, i)
      const raw = close < 0 ? html.slice(i) : html.slice(i, close)
      text = RCDATA.has(tag) ? decodeEntities(raw) : raw
      i = close < 0 ? html.length : close
    }
    elements.push(new LiteElement(tag, attrs, text))
  }
  return new LiteDocument(elements) as unknown as Document
}

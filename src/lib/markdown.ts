import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked, type Token } from 'marked'

// Replies are untrusted. Raw HTML is shown as text, images become a label, and links are shown
// but can't be followed. DOMPurify then enforces a short list of harmless tags as a second layer.
// The app's content security policy, which blocks all network access, is the third.

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const TAGS =
  'p br hr h1 h2 h3 h4 h5 h6 strong em del code pre blockquote ul ol li table thead tbody tr th td div span button'.split(' ')

let highlight = true

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => escape(text),
    image: ({ text }) => `<span class="blocked">[image blocked${text ? `: ${escape(text)}` : ''}]</span>`,
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens)
      const shown = label === escape(href) ? '' : ` <span class="url">(${escape(href)})</span>`
      return `<span class="link">${label}</span>${shown}`
    },
    checkbox: ({ checked }) => (checked ? '☑ ' : '☐ '),
    code({ text, lang }) {
      const name = lang?.trim().split(/\s+/)[0] ?? ''
      const html =
        highlight && hljs.getLanguage(name) ? hljs.highlight(text, { language: name }).value : escape(text)
      return (
        `<div class="code"><div class="code-bar"><span>${escape(name)}</span>` +
        `<button type="button" class="copy">Copy</button></div><pre><code>${html}</code></pre></div>`
      )
    },
  },
})

function render(token: Token, final: boolean): string {
  highlight = final
  const html = marked.parser([token])
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ['class', 'type', 'start', 'align'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
}

/**
 * Turns a growing Markdown string into a list of HTML blocks. Once a later block has begun, the
 * earlier ones can't change, so only the last block is parsed and drawn again for new text.
 */
export class MarkdownStream {
  blocks: string[] = []
  #settled = 0
  #tail = ''

  push(text: string) {
    this.#tail += text
    this.#update(false)
  }

  finish() {
    this.#update(true)
  }

  #update(final: boolean) {
    // A lone \r at the end may be the first half of a line ending, so leave it for next time.
    this.#tail = this.#tail.replace(/\r\n/g, '\n')
    const tokens = marked.lexer(this.#tail).filter((t) => t.type !== 'space' && t.type !== 'def')
    const last = tokens.at(-1)
    if (!last) return
    const done = final ? tokens : tokens.slice(0, -1)

    const blocks = this.blocks.slice(0, this.#settled)
    for (const token of done) blocks.push(render(token, true))
    this.#settled = blocks.length
    if (final) {
      this.#tail = ''
    } else {
      blocks.push(render(last, false))
      if (done.length) this.#tail = this.#tail.slice(this.#tail.lastIndexOf(last.raw))
    }
    this.blocks = blocks
  }
}

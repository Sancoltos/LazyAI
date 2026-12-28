import { describe, expect, it } from 'vitest'
import { MarkdownStream } from './markdown'

function whole(text: string) {
  const s = new MarkdownStream()
  s.push(text)
  s.finish()
  return s.blocks
}

function inPieces(text: string, size: number) {
  const s = new MarkdownStream()
  for (let i = 0; i < text.length; i += size) s.push(text.slice(i, i + size))
  s.finish()
  return s.blocks
}

const SAMPLE = `# Title

Some **bold** text with \`code\`.

- one
- two

  still two
- three

\`\`\`js
const a = 1

const b = "<b>"
\`\`\`

| a | b |
|---|---|
| 1 | 2 |

> quote

same

same

The end.`

describe('MarkdownStream', () => {
  it('gives the same result however the text arrives', () => {
    const expected = whole(SAMPLE)
    expect(expected).toHaveLength(9)
    for (const size of [1, 2, 3, 7, 50]) expect(inPieces(SAMPLE, size)).toEqual(expected)
    expect(inPieces(SAMPLE.replace(/\n/g, '\r\n'), 1)).toEqual(expected)
  })

  it('leaves finished blocks alone', () => {
    const s = new MarkdownStream()
    s.push('First.\n\nSec')
    const first = s.blocks[0]
    s.push('ond.\n\nThird')
    expect(s.blocks).toHaveLength(3)
    expect(s.blocks[0]).toBe(first)
  })

  it('shows an unfinished code block as code', () => {
    const s = new MarkdownStream()
    s.push('```python\nprint("hi")')
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toContain('<pre><code>print("hi")')
  })

  it('highlights known languages and copes with unknown ones', () => {
    expect(whole('```js\nconst a = 1\n```')[0]).toContain('hljs-keyword')
    expect(whole('```nonsense\n<x>\n```')[0]).toContain('&lt;x&gt;')
  })
})

describe('untrusted content', () => {
  const nasty = [
    '![x](https://evil.example/a.png)',
    '![x][r]\n\n[r]: https://evil.example/a.png',
    '<img src="https://evil.example/a.png">',
    'text <img src=x onerror=alert(1)> text',
    '<script src="https://evil.example/a.js"></script>',
    '<style>@import "https://evil.example/a.css"</style>',
    '<iframe src="https://evil.example"></iframe>',
    '<svg><image href="https://evil.example/a.png"/></svg>',
    '[click](javascript:alert(1))',
    '[click](https://evil.example "t")',
    'https://evil.example',
    '```"><img src=x>\ncode\n```',
    '<div style="background:url(https://evil.example/a.png)">x</div>',
  ]

  it.each(nasty)('is inert: %s', (text) => {
    for (const blocks of [whole(text), inPieces(text, 1)]) {
      const root = document.createElement('div')
      root.innerHTML = blocks.join('')
      expect(root.querySelector('img,script,style,iframe,svg,image,a,link,video,audio,object,embed,form,input')).toBeNull()
      for (const el of root.querySelectorAll('*'))
        for (const { name } of el.attributes) expect(['class', 'type', 'start', 'align']).toContain(name)
    }
  })

  it('still shows where a link points', () => {
    expect(whole('[docs](https://example.com/x)')[0]).toContain('docs</span> <span class="url">(https://example.com/x)')
  })
})

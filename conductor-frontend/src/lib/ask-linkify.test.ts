import { describe, it, expect } from 'vitest'
import { linkifyPagePaths } from './ask-linkify'

describe('linkifyPagePaths', () => {
  it('links inline-code page paths', () => {
    expect(linkifyPagePaths('See `engineering/deploy.md` now')).toBe('See [`engineering/deploy.md`](/engineering/deploy.md) now')
  })

  it('leaves fenced code blocks alone', () => {
    const src = 'Run:\n```\ncat `a/b.md`\n```\nthen `c/d.md`'
    expect(linkifyPagePaths(src)).toBe('Run:\n```\ncat `a/b.md`\n```\nthen [`c/d.md`](/c/d.md)')
  })

  it('leaves an unterminated fence alone', () => {
    expect(linkifyPagePaths('```\n`a/b.md`')).toBe('```\n`a/b.md`')
  })

  it('does not rewrite inside an existing markdown link', () => {
    const src = 'Read [the `a/b.md` page](https://x.test/a) and `c/d.md`'
    expect(linkifyPagePaths(src)).toBe('Read [the `a/b.md` page](https://x.test/a) and [`c/d.md`](/c/d.md)')
  })
})

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { MarkdownRenderer } from './MarkdownRenderer'

const html = (content: string, softBreaks?: boolean) =>
  render(<MarkdownRenderer content={content} softBreaks={softBreaks} />).container

describe('MarkdownRenderer softBreaks', () => {
  it('starts a new line at each single line break, in paragraphs and list items', () => {
    const c = html('Steps:\nOpen **the\napp**\r\nTap Save\n\n- one\n  more', true)
    expect(c.querySelectorAll('p')[0].querySelectorAll('br')).toHaveLength(3)
    expect(c.querySelector('li')!.querySelectorAll('br')).toHaveLength(1)
  })

  it('gives an explicit hard break one line, and leaves code alone', () => {
    const c = html('a  \nb\n\n```\nx\ny\n```', true)
    expect(c.querySelectorAll('br')).toHaveLength(1)
    expect(c.querySelector('pre code')!.textContent).toBe('x\ny\n')
  })

  it('is off by default: documents keep standard markdown', () => {
    expect(html('a\nb').querySelector('br')).toBeNull()
  })
})

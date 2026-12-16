import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'
import { HtmlPreview } from './HtmlPreview'
import { HTML_DOCUMENT_CSP, HTML_FRAME_SANDBOX } from '@/components/markdown/htmlDocument'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const frame = () => screen.getByTitle('HTML preview') as HTMLIFrameElement

describe('HtmlPreview', () => {
  it('TP-13 shows the new heading within 1 s of the last keystroke', () => {
    vi.useFakeTimers()
    const { rerender } = render(<HtmlPreview html="<h1>Old</h1>" />)
    expect(frame().getAttribute('srcdoc')).toContain('<h1>Old</h1>')
    rerender(<HtmlPreview html="<h1>New</h1>" />)
    act(() => { vi.advanceTimersByTime(300) })
    rerender(<HtmlPreview html="<h1>Newer</h1>" />)
    act(() => { vi.advanceTimersByTime(200) })
    expect(frame().getAttribute('srcdoc')).toContain('<h1>Old</h1>') // still typing: not reloaded yet
    act(() => { vi.advanceTimersByTime(800) })
    expect(frame().getAttribute('srcdoc')).toContain('<h1>Newer</h1>')
  })

  it('TP-14 uses the viewer sandbox without allow-same-origin, and the viewer CSP', () => {
    render(<HtmlPreview html="<script>document.cookie</script>" />)
    expect(frame().getAttribute('sandbox')).toBe(HTML_FRAME_SANDBOX)
    expect(frame().getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(frame().getAttribute('srcdoc')).toContain(`Content-Security-Policy" content="${HTML_DOCUMENT_CSP}"`)
  })
})

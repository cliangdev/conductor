import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FullViewToggle, isFullViewShortcut } from './FullViewToggle'

describe('FullViewToggle', () => {
  it('is not hidden at any screen size when closed', () => {
    render(<FullViewToggle open={false} onToggle={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Full view' })
    expect(button.className).not.toMatch(/(^|\s)(max-\w+:)?hidden(\s|$)|sm:inline-flex/)
  })

  it('is labelled Exit full view when open', () => {
    render(<FullViewToggle open onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Exit full view' })).toBeInTheDocument()
  })
})

describe('isFullViewShortcut', () => {
  function keyFrom(html: string, key = 'f') {
    document.body.innerHTML = html
    const target = document.getElementById('t')!
    let event!: KeyboardEvent
    target.addEventListener('keydown', (e) => { event = e }, { once: true })
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    return event
  }

  it('fires for F on the page body', () => {
    expect(isFullViewShortcut(keyFrom('<div id="t"></div>'))).toBe(true)
  })

  it('ignores F typed into the Monaco edit context (TP-178)', () => {
    expect(isFullViewShortcut(keyFrom('<div class="monaco-editor"><div id="t" class="native-edit-context"></div></div>', 'F'))).toBe(false)
  })

  it('ignores F typed into a role=textbox editor', () => {
    expect(isFullViewShortcut(keyFrom('<div id="t" role="textbox"></div>'))).toBe(false)
  })
})

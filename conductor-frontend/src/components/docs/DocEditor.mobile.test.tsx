import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))

import { DocEditor } from './DocEditor'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const props = {
  initialContent: '# Hello',
  initialHash: 'h1',
  title: 'Runbook',
  canEdit: true,
  save: vi.fn(),
  loadLatest: vi.fn(),
  onSaved: vi.fn(),
  onCancel: vi.fn(),
}

describe('DocEditor below md (AC-P0-5.3)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    isDesktop.mockReturnValue(false)
  })

  it('renders the doc read-only with the notice and no edit controls', () => {
    render(<DocEditor {...props} />)
    expect(screen.getByTestId('md').textContent).toBe('# Hello')
    expect(screen.getByText(/best edited on desktop/i)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('still renders the editor on desktop', () => {
    isDesktop.mockReturnValue(true)
    render(<DocEditor {...props} />)
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })
})

describe('DocEditor image upload is opt-in', () => {
  beforeEach(() => isDesktop.mockReturnValue(true))

  it('hides the image control without an upload callback and shows it with one', () => {
    const { unmount } = render(<DocEditor {...props} />)
    expect(screen.queryByTitle('Upload image')).not.toBeInTheDocument()
    unmount()
    render(<DocEditor {...props} uploadImage={vi.fn()} />)
    expect(screen.getByTitle('Upload image')).toBeInTheDocument()
  })
})

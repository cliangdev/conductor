import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Modal } from './modal'
import { ConfirmModal } from './confirm-modal'
import { Input } from './input'
import { Textarea } from './textarea'
import { Select } from './select'

describe('Modal on phones', () => {
  it('is a full-height dvh sheet below md and the centered dialog at md+', () => {
    render(<Modal open onOpenChange={vi.fn()} title="Invite" footer={<button>Send</button>}><p>body</p></Modal>)
    const cls = screen.getByRole('dialog').className
    for (const c of ['inset-0', 'h-dvh', 'max-h-dvh', 'md:inset-auto', 'md:left-1/2', 'md:top-1/2', 'md:max-h-[90vh]', 'md:max-w-md', 'md:rounded-lg']) {
      expect(cls).toContain(c)
    }
  })

  it('scrolls the body and keeps the footer pinned with safe-area padding', () => {
    render(<Modal open onOpenChange={vi.fn()} title="Invite" footer={<button>Send</button>}><p>body</p></Modal>)
    expect(screen.getByText('body').parentElement!.className).toContain('overflow-y-auto')
    const footer = screen.getByRole('button', { name: 'Send' }).parentElement!
    expect(footer.className).toContain('pb-safe')
    expect(footer.parentElement!.className).toContain('shrink-0')
  })

  it('ConfirmModal renders through the same sheet', () => {
    render(<ConfirmModal open title="Delete" confirmLabel="Delete" onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByRole('dialog').className).toContain('h-dvh')
  })
})

describe('form controls', () => {
  it('are text-sm, with text-base (16px) below md only', () => {
    render(<><Input aria-label="i" /><Textarea aria-label="t" /><Select aria-label="s"><option>a</option></Select></>)
    for (const name of ['i', 't', 's']) {
      const cls = screen.getByLabelText(name).className.split(/\s+/)
      expect(cls).toContain('text-sm')
      expect(cls).toContain('max-md:text-base')
    }
  })

  it("keep a caller's smaller desktop size and still get 16px below md", () => {
    render(<><Input aria-label="i" className="text-xs" /><Select aria-label="s" className="text-xs"><option>a</option></Select></>)
    for (const name of ['i', 's']) {
      const cls = screen.getByLabelText(name).className.split(/\s+/)
      expect(cls).toContain('text-xs')
      expect(cls).not.toContain('text-sm')
      expect(cls).not.toContain('md:text-sm')
      expect(cls).toContain('max-md:text-base')
    }
  })
})

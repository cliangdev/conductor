import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { HTML_FRAME_SANDBOX } from '@/components/markdown/htmlDocument'
import { InlineChanges } from './InlineChanges'

vi.mock('@/components/markdown/MermaidDiagram', () => ({ MermaidDiagram: () => null }))

const vc = (number: number, content: string): VersionContent => ({
  version: { number, sizeBytes: content.length, contentHash: `h${number}`, author: { label: 'A' }, source: 'web', createdAt: '2026-12-01T12:00:00Z' } as VersionSummary,
  content,
})

describe('InlineChanges markdown', () => {
  it('renders insertions and deletions and reports the count', () => {
    const onCount = vi.fn()
    const { container } = render(<InlineChanges kind="markdown" previous={vc(1, 'Hello old world')} current={vc(2, 'Hello new world')} onCount={onCount} />)
    expect(container.querySelector('del[data-cdr-change="0"]')?.textContent).toBe('old')
    expect(container.querySelector('ins[data-cdr-change="1"]')?.textContent).toBe('new')
    expect(onCount).toHaveBeenCalledWith(2)
  })
  it('marks the active change', () => {
    const { container } = render(<InlineChanges kind="markdown" previous={vc(1, 'a b')} current={vc(2, 'a c b')} activeChange={0} />)
    expect(container.querySelector('[data-cdr-change="0"]')).toHaveAttribute('data-active')
  })
  it('marks every element of a multi-block removal as active', () => {
    const { container } = render(<InlineChanges kind="markdown" previous={vc(1, 'keep\n\ngone one\n\ngone two\n\ntail')} current={vc(2, 'keep\n\ntail')} activeChange={0} />)
    const active = container.querySelectorAll('[data-cdr-change="0"][data-active]')
    expect(active.length).toBe(container.querySelectorAll('[data-cdr-change="0"]').length)
    expect(active.length).toBeGreaterThan(1)
  })
  it('renders raw HTML in markdown as inert text, not elements', () => {
    const { container } = render(<InlineChanges kind="markdown" previous={vc(1, 'a')} current={vc(2, 'a <img src=x onerror=alert(1)>')} />)
    expect(container.querySelector('img')).toBeNull()
  })
  it('renders unmarked with count 0 when there is no previous version', () => {
    const onCount = vi.fn()
    const { container } = render(<InlineChanges kind="markdown" previous={null} current={vc(1, 'First')} onCount={onCount} />)
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(container.querySelector('ins,del')).toBeNull()
    expect(onCount).toHaveBeenCalledWith(0)
  })
  it('reports 0 for identical versions', () => {
    const onCount = vi.fn()
    const { container } = render(<InlineChanges kind="markdown" previous={vc(1, 'Same')} current={vc(2, 'Same')} onCount={onCount} />)
    expect(container.querySelector('ins,del')).toBeNull()
    expect(onCount).toHaveBeenCalledWith(0)
  })
  it('shows a note and reports -1 when too large', () => {
    const onCount = vi.fn()
    const big = 'word '.repeat(70000)
    render(<InlineChanges kind="markdown" previous={vc(1, big)} current={vc(2, big + 'x')} onCount={onCount} />)
    expect(screen.getByText('Too large to highlight changes. Use Source to compare.')).toBeInTheDocument()
    expect(onCount).toHaveBeenCalledWith(-1)
  })
})

describe('InlineChanges html', () => {
  it('renders a sandboxed frame whose document marks the change', () => {
    const { container } = render(<InlineChanges kind="html" previous={vc(1, '<p>a b</p>')} current={vc(2, '<p>a new b</p>')} />)
    const frame = container.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe(HTML_FRAME_SANDBOX)
    expect(frame.getAttribute('srcdoc')).toContain('<ins data-cdr-change="0">new </ins>')
  })
  it('injects the change style and scroll listener only when marks are shown', () => {
    const marked = render(<InlineChanges kind="html" previous={vc(1, '<p>a</p>')} current={vc(2, '<p>b</p>')} />)
    const doc = marked.container.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(doc).toContain('ins{background')
    expect(doc).toContain('conductor:scroll-to-change')
    const plain = render(<InlineChanges kind="html" previous={null} current={vc(1, '<p>a</p>')} />)
    const doc2 = plain.container.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(doc2).not.toContain('ins{background')
    expect(doc2).not.toContain('conductor:scroll-to-change')
  })
  it('scrolls to our marker even when the document has its own data-change="0"', () => {
    const { container } = render(<InlineChanges kind="html" previous={vc(1, '<p data-change="0">a b</p>')} current={vc(2, '<p data-change="0">a new b</p>')} />)
    const srcdoc = container.querySelector('iframe')!.getAttribute('srcdoc')!
    const script = /<script>([\s\S]*?)<\/script>/.exec(srcdoc)![1]!
    document.body.innerHTML = srcdoc.slice(srcdoc.indexOf('<p data-change'), srcdoc.indexOf('</p>') + 4)
    const own = document.querySelector('p')!
    const ours = document.querySelector('ins')!
    own.scrollIntoView = vi.fn()
    ours.scrollIntoView = vi.fn()
    new Function(script)()
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'conductor:scroll-to-change', index: 0 }, source: window.parent }))
    expect(ours.scrollIntoView).toHaveBeenCalled()
    expect(own.scrollIntoView).not.toHaveBeenCalled()
    expect(ours).toHaveAttribute('data-active')
    document.body.innerHTML = ''
  })
  it('styles a removed block in the frame', () => {
    const { container } = render(<InlineChanges kind="html" previous={vc(1, '<p>a</p><p>b</p>')} current={vc(2, '<p>a</p>')} />)
    const doc = container.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(doc).toContain('[data-cdr-change-block]{background')
    expect(doc).toContain('<p data-cdr-change-block><del data-cdr-change="0">b</del></p>')
  })
  it('marks every element of a change as active in the frame script', () => {
    const { container } = render(<InlineChanges kind="html" previous={vc(1, '<p>a</p><p>b</p><p>c</p>')} current={vc(2, '<p>a</p>')} />)
    const srcdoc = container.querySelector('iframe')!.getAttribute('srcdoc')!
    const script = /<script>([\s\S]*?)<\/script>/.exec(srcdoc)![1]!
    document.body.innerHTML = '<p data-cdr-change-block><del data-cdr-change="0">b</del></p><p data-cdr-change-block><del data-cdr-change="0">c</del></p>'
    const dels = document.querySelectorAll('del')
    dels[0]!.scrollIntoView = vi.fn()
    dels[1]!.scrollIntoView = vi.fn()
    new Function(script)()
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'conductor:scroll-to-change', index: 0 }, source: window.parent }))
    expect(dels[0]).toHaveAttribute('data-active')
    expect(dels[1]).toHaveAttribute('data-active')
    expect(dels[0]!.scrollIntoView).toHaveBeenCalled()
    expect(dels[1]!.scrollIntoView).not.toHaveBeenCalled()
    document.body.innerHTML = ''
  })
})

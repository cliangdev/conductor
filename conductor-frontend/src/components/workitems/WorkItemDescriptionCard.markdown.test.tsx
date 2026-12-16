import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkItemDescriptionCard } from './WorkItemDescriptionCard'

function renderCard(description: string, isCaption = false) {
  return render(
    <WorkItemDescriptionCard
      projectId="p"
      workItemId="w"
      token="t"
      description={description}
      status="OPEN"
      isCaption={isCaption}
      canEdit={false}
      onSaved={() => {}}
    />
  )
}

describe('WorkItemDescriptionCard markdown', () => {
  it('renders bold text and a link on a non-publishing item', () => {
    renderCard('Some **Bold** words and a [link](https://example.com)')
    expect(screen.getByText('Bold').tagName).toBe('STRONG')
    expect(screen.getByRole('link', { name: 'link' })).toHaveAttribute('href', 'https://example.com')
  })

  it('does not run a script tag or keep a javascript: href', () => {
    const { container } = renderCard('<script>window.__pwned = 1</script>\n\n[bad](javascript:alert(1))')
    expect(container.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '')
    expect(hrefs.some((h) => h.toLowerCase().startsWith('javascript:'))).toBe(false)
  })

  it('keeps a Post caption as plain text', () => {
    const { container } = renderCard('**not bold**\nsecond line', true)
    expect(container.querySelector('strong')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe('**not bold**\nsecond line')
  })
})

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

  it('does not run a script tag', () => {
    const { container } = renderCard('<script>window.__pwned = 1</script>')
    expect(container.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<b>x</b>',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
  ])('drops the address of an unsafe link: %s', (url) => {
    renderCard(`[bad](${url})`)
    // The link must have rendered, or an empty href would prove nothing.
    const link = screen.getByText('bad').closest('a')
    expect(link).not.toBeNull()
    expect(link?.getAttribute('href') ?? '').toBe('')
  })

  it('keeps a Post caption as plain text', () => {
    const { container } = renderCard('**not bold**\nsecond line', true)
    expect(container.querySelector('strong')).toBeNull()
    expect(container.querySelector('p')?.textContent).toBe('**not bold**\nsecond line')
  })
})

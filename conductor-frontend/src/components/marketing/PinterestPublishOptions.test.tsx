import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  PinterestPublishOptions,
  normalizePinterestOptions,
  pinterestLinkProblem,
  type PinterestPublishOptionValues,
} from './PinterestPublishOptions'

const BOARDS = [
  { id: 'b1', name: 'Recipes', privacy: 'PUBLIC' },
  { id: 'b2', name: 'Drafts', privacy: 'SECRET' },
]

function renderOptions(props: Partial<React.ComponentProps<typeof PinterestPublishOptions>> = {}) {
  const onChange = vi.fn()
  const onRefreshBoards = vi.fn(async () => {})
  const result = render(
    <PinterestPublishOptions
      idPrefix="pi-conn-a"
      boards={BOARDS}
      onRefreshBoards={onRefreshBoards}
      value={{}}
      onChange={onChange}
      {...props}
    />
  )
  return { onChange, onRefreshBoards, ...result }
}

describe('pinterestLinkProblem', () => {
  it('accepts empty and absolute http(s) links', () => {
    expect(pinterestLinkProblem(undefined)).toBeNull()
    expect(pinterestLinkProblem('')).toBeNull()
    expect(pinterestLinkProblem('https://apps.apple.com/app/id1?pt=1&ct=x')).toBeNull()
    expect(pinterestLinkProblem('http://example.com')).toBeNull()
  })
  it('rejects relative, other-scheme and over-long links', () => {
    expect(pinterestLinkProblem('example.com')).not.toBeNull()
    expect(pinterestLinkProblem('ftp://example.com')).not.toBeNull()
    expect(pinterestLinkProblem('https://example.com/' + 'a'.repeat(2048))).toMatch(/2048/)
  })
})

describe('normalizePinterestOptions', () => {
  it('carries through whatever was stored without inventing fields', () => {
    expect(normalizePinterestOptions(null)).toEqual({})
    expect(normalizePinterestOptions({ boardId: 'b1' })).toEqual({ boardId: 'b1' })
  })
})

describe('PinterestPublishOptions', () => {
  it('lists the boards by name and marks secret ones', () => {
    renderOptions()
    const select = screen.getByLabelText('Board') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Choose a board',
      'Recipes',
      'Drafts (secret)',
    ])
  })

  it('reports the chosen board, and clears it', async () => {
    const { onChange } = renderOptions({ value: { boardId: 'b1' } })
    await userEvent.selectOptions(screen.getByLabelText('Board'), 'b2')
    expect(onChange).toHaveBeenCalledWith({ boardId: 'b2' })
    await userEvent.selectOptions(screen.getByLabelText('Board'), '')
    expect(onChange).toHaveBeenLastCalledWith({ boardId: undefined })
  })

  it('says boards have not been loaded when the list is null, and offers refresh', () => {
    renderOptions({ boards: null })
    expect(screen.getByText(/boards haven.t been loaded yet/i)).toBeInTheDocument()
    expect(screen.queryByLabelText('Board')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /refresh boards/i })).toBeEnabled()
  })

  it('says the account has no boards when the list is empty', () => {
    renderOptions({ boards: [] })
    expect(screen.getByText('This account has no boards. Create one on Pinterest, then refresh.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Board')).not.toBeInTheDocument()
  })

  it('refreshes the boards and shows a failure', async () => {
    const { onRefreshBoards } = renderOptions()
    await userEvent.click(screen.getByRole('button', { name: /refresh boards/i }))
    expect(onRefreshBoards).toHaveBeenCalledTimes(1)

    const failing = vi.fn(async () => {
      throw new Error('Pinterest is down')
    })
    renderOptions({ onRefreshBoards: failing })
    await userEvent.click(screen.getAllByRole('button', { name: /refresh boards/i })[1]!)
    expect(await screen.findByRole('alert')).toHaveTextContent(/pinterest is down|could not refresh/i)
  })

  it('flags a stored board the account no longer has', () => {
    renderOptions({ value: { boardId: 'gone' } })
    expect(screen.getByText(/isn.t on the account any more/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Board')).toHaveValue('gone')
  })

  it('suggests the tracked link without writing anything on mount', () => {
    const { onChange } = renderOptions({ trackedLink: 'https://apps.apple.com/app/id1?ct=p1' })
    expect(screen.getByText(/https:\/\/apps\.apple\.com\/app\/id1\?ct=p1/)).toBeInTheDocument()
    expect(screen.getByLabelText('Link')).toHaveValue('')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('sets the link only when Use tracked link is clicked', async () => {
    const { onChange } = renderOptions({ trackedLink: 'https://apps.apple.com/app/id1?ct=p1', value: { boardId: 'b1' } })
    await userEvent.click(screen.getByRole('button', { name: 'Use tracked link' }))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ boardId: 'b1', link: 'https://apps.apple.com/app/id1?ct=p1' })
  })

  it('does not suggest it once a link is set or when disabled', () => {
    renderOptions({ trackedLink: 'https://t.example', value: { link: 'https://mine.example' } })
    expect(screen.queryByRole('button', { name: 'Use tracked link' })).not.toBeInTheDocument()
    renderOptions({ trackedLink: 'https://t.example', disabled: true })
    expect(screen.getAllByRole('button', { name: 'Use tracked link' })[0]).toBeDisabled()
  })

  it('explains a link that is the tracked link', () => {
    renderOptions({
      trackedLink: 'https://apps.apple.com/app/id1?ct=p1',
      value: { link: 'https://apps.apple.com/app/id1?ct=p1' },
    })
    expect(screen.getByText(/your post.s tracked app store link/i)).toBeInTheDocument()
  })

  it('does not overwrite a link that is already set', () => {
    const { onChange } = renderOptions({ trackedLink: 'https://tracked.example/x', value: { link: 'https://mine.example' } })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('validates the link inline', () => {
    renderOptions({ value: { link: 'not a link' } })
    expect(screen.getByText(/full link starting with http/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Link')).toHaveAttribute('aria-invalid', 'true')
  })

  it('omits the link when cleared', () => {
    const { onChange } = renderOptions({ value: { link: 'https://a.example' } })
    fireEvent.change(screen.getByLabelText('Link'), { target: { value: '' } })
    expect(onChange).toHaveBeenCalledWith({ link: undefined })
  })

  it('counts the alt text against 500 characters', () => {
    renderOptions({ value: { altText: 'a tidy plate' } })
    expect(screen.getByLabelText('Alt text')).toHaveAttribute('maxLength', '500')
    expect(screen.getByLabelText('Alt text length')).toHaveTextContent('12/500')
  })

  it('says a carousel ignores alt text', () => {
    renderOptions({ isCarousel: true })
    expect(screen.getByText(/carousel pin ignores it/i)).toBeInTheDocument()
  })

  it('toggles the AI-modified label', async () => {
    const value: PinterestPublishOptionValues = { boardId: 'b1' }
    const { onChange } = renderOptions({ value })
    const toggle = screen.getByRole('switch', { name: 'Label this Pin as AI-modified' })
    expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith({ boardId: 'b1', aiModified: true })
  })

  it('disables every control when disabled', () => {
    renderOptions({ disabled: true })
    expect(screen.getByLabelText('Board')).toBeDisabled()
    expect(screen.getByLabelText('Link')).toBeDisabled()
    expect(screen.getByLabelText('Alt text')).toBeDisabled()
    expect(screen.getByRole('switch')).toBeDisabled()
    expect(screen.getByRole('button', { name: /refresh boards/i })).toBeDisabled()
  })
})

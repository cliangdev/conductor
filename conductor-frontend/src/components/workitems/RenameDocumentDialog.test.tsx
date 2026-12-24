import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RenameDocumentDialog } from './RenameDocumentDialog'

function setup(filename: string, onRename = vi.fn().mockResolvedValue(undefined)) {
  render(
    <RenameDocumentDialog open filename={filename} existingFilenames={[filename, 'other.md']} onRename={onRename} onClose={vi.fn()} />,
  )
  return onRename
}

describe('RenameDocumentDialog commands warning', () => {
  it.each(['prd.html', 'prd.md', 'test-plan.md'])('TP-38 warns before confirm that commands look for %s', (name) => {
    setup(name)

    const note = screen.getByTestId('command-name-warning')
    expect(note).toHaveTextContent(/Conductor commands/)
    expect(note).toHaveTextContent(/PRD, breakdown, implement/)
  })

  it.each(['notes.md', 'prd-draft.md', 'PRD.md'])('TP-38 shows no warning for %s', (name) => {
    setup(name)

    expect(screen.queryByTestId('command-name-warning')).toBeNull()
  })
})

describe('RenameDocumentDialog warning semantics', () => {
  it('is an alert, and the field it belongs to is described by it', () => {
    setup('prd.md')

    const warning = screen.getByTestId('command-name-warning')
    expect(warning).toHaveAttribute('role', 'alert')
    expect(screen.getByLabelText('Filename')).toHaveAttribute('aria-describedby', expect.stringContaining(warning.id))
    expect(screen.getByLabelText('Filename')).toHaveAccessibleDescription(/Conductor commands/)
  })

  it('keeps the field described by the error as well when a name is refused', async () => {
    setup('prd.md')
    const input = screen.getByLabelText('Filename')

    await userEvent.clear(input)
    await userEvent.type(input, 'a.html')
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))

    expect(input).toHaveAccessibleDescription(/Conductor commands.*Keep the \.md extension\./)
  })

  it('has no description for a name commands do not look for', () => {
    setup('notes.md')

    expect(screen.getByLabelText('Filename')).not.toHaveAttribute('aria-describedby')
  })
})

describe('RenameDocumentDialog extension rule', () => {
  it('refuses a different extension before sending', async () => {
    const onRename = setup('a.md')
    const input = screen.getByLabelText('Filename')

    await userEvent.clear(input)
    await userEvent.type(input, 'a.html')
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Keep the .md extension.')
    expect(onRename).not.toHaveBeenCalled()
  })

  it.each([['a.html', 'b.htm'], ['A.MD', 'b.MD'], ['notes.txt', 'n2.txt']])('sends %s renamed to %s', async (from, to) => {
    const onRename = setup(from)
    const input = screen.getByLabelText('Filename')

    await userEvent.clear(input)
    await userEvent.type(input, to)
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))

    await waitFor(() => expect(onRename).toHaveBeenCalledWith(to))
  })

  it('sends a new name with the same extension', async () => {
    const onRename = setup('a.html')
    const input = screen.getByLabelText('Filename')

    await userEvent.clear(input)
    await userEvent.type(input, 'b.html')
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }))

    await waitFor(() => expect(onRename).toHaveBeenCalledWith('b.html'))
  })
})

describe('RenameDocumentDialog hint (TP-180)', () => {
  it('says in plain words which extension rename keeps, and no jargon', () => {
    setup('notes.md')
    expect(screen.getByText("Keep the .md extension. It can't contain / or \\.")).toBeInTheDocument()
    expect(screen.queryByText(/bytes|control characters/)).not.toBeInTheDocument()
  })
})

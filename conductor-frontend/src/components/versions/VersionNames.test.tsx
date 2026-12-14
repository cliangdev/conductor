import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import { groupVersions } from './groupVersions'
import type { VersionPage, VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, author: { label: `Author ${number}` }, source: 'web',
  createdAt: new Date(Date.UTC(2026, 11, 1, 12, number)).toISOString(), ...extra,
})

const all = Array.from({ length: 9 }, (_, i) => v(9 - i, i === 2 ? { name: 'Approved for build' } : {}))

function setup(opts: { canName?: boolean; versions?: VersionSummary[]; rename?: (n: number, name: string) => Promise<VersionSummary> } = {}) {
  const versions = opts.versions ?? all
  const listVersions = vi.fn(async (_cursor: string | null, namedOnly?: boolean): Promise<VersionPage> => ({
    versions: namedOnly ? versions.filter((x) => x.name) : versions,
  }))
  const rename = opts.rename ?? vi.fn(async (n: number, name: string) => v(n, { name: name.trim() || null }))
  render(
    <VersionHistoryPanel documentName="prd.md"
      listVersions={listVersions}
      readVersion={async (n) => ({ version: v(n), content: `text ${n}` })}
      renderVersion={(r) => <article>{r.content}</article>}
      onClose={() => {}}
      namedFilter
      renameVersion={opts.canName === false ? undefined : rename}
    />,
  )
  return { listVersions, rename }
}

const menu = async (n: number) => userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
const names = () => screen.getByRole('combobox', { name: 'Show versions' })
const listed = (n: number) => screen.queryByRole('button', { name: new RegExp(`v${n}(?!\\d)`) })

describe('version names', () => {
  it('Named only lists the named version and hides unnamed ones', async () => {
    const { listVersions } = setup()
    await screen.findByRole('button', { name: /v8(?!\d)/ })

    await userEvent.selectOptions(names(), 'Named versions')

    expect(await screen.findByText('Approved for build')).toBeInTheDocument()
    expect(listVersions).toHaveBeenCalledWith(null, true)
    expect(listed(7)).toBeInTheDocument()
    expect(listed(8)).not.toBeInTheDocument()

    await userEvent.selectOptions(names(), 'All versions')
    expect(await screen.findByRole('button', { name: /v8(?!\d)/ })).toBeInTheDocument()
  })

  it('shows an empty note when nothing is named', async () => {
    setup({ versions: [v(2), v(1)] })
    await screen.findByRole('button', { name: /v2(?!\d)/ })
    await userEvent.selectOptions(names(), 'Named versions')
    expect(await screen.findByText('No named versions')).toBeInTheDocument()
  })

  it('names a version through the dialog, saving the typed name', async () => {
    const { rename } = setup()
    await menu(3)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Name version' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Ship it')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(rename).toHaveBeenCalledWith(3, 'Ship it')
    expect(await screen.findByText('Ship it')).toBeInTheDocument()
  })

  it('renames and clears an existing name', async () => {
    const { rename } = setup()
    await menu(7)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename version' }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByLabelText('Name')
    expect(input).toHaveValue('Approved for build')
    await userEvent.clear(input)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(rename).toHaveBeenCalledWith(7, '')
    await vi.waitFor(() => expect(screen.queryByText('Approved for build')).not.toBeInTheDocument())
  })

  it('refuses a name over 100 characters after trimming without calling the server', async () => {
    const { rename } = setup()
    await menu(3)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Name version' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByLabelText('Name'))
    await userEvent.paste('x'.repeat(101))

    expect(within(dialog).getByRole('alert')).toHaveTextContent('at most 100')
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(rename).not.toHaveBeenCalled()
  })

  it('shows a server refusal in the dialog and keeps the old name', async () => {
    setup({ rename: async () => { throw Object.assign(new Error('x'), { status: 422, detail: 'A version name is at most 100 characters.' }) } })
    await menu(7)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename version' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText(/at most 100/)).toBeInTheDocument()
  })

  it('offers no naming to someone who may not edit', async () => {
    setup({ canName: false })
    expect(await screen.findByRole('combobox', { name: 'Show versions' })).toBeInTheDocument()
    await menu(3)
    expect(await screen.findByRole('menuitem', { name: 'Compare with current' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Name version|Rename version/ })).not.toBeInTheDocument()
  })

  it('shows markup in a name as literal text', async () => {
    const hostile = '<b>bold</b><script>alert(1)</script>'
    const { container } = render(
      <VersionHistoryPanel documentName="prd.md"
        listVersions={async () => ({ versions: [v(2, { name: hostile }), v(1)] })}
        readVersion={async (n) => ({ version: v(n), content: '' })}
        renderVersion={() => null}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText(hostile)).toBeInTheDocument()
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
  })
})

describe('groupVersions and names', () => {
  it('keeps a named version out of a group and splits the run around it', () => {
    const same = (n: number, extra: Partial<VersionSummary> = {}) => v(n, { author: { label: 'Claude' }, ...extra })
    const entries = groupVersions([same(5), same(4), same(3, { name: 'Landmark' }), same(2), same(1)])
    expect(entries.map((e) => (e.kind === 'group' ? e.versions.map((x) => x.number) : [e.version.number])))
      .toEqual([[5, 4], [3], [2, 1]])
  })
})

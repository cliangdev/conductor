import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const push = vi.fn()
const auth = { accessToken: null as string | null, loading: true, user: null as { id: string } | null }

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useParams: () => ({ projectId: 'p1', docId: 'd1' }),
  usePathname: () => '/app/projects/p1/docs/d1/edit',
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }))
// A cold load: the project list has not arrived, so there is no active workspace yet.
vi.mock('@/contexts/ProjectContext', () => ({
  useProject: () => ({ projects: [], activeProject: null, loading: true }),
}))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({ MarkdownRenderer: () => <div /> }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
vi.mock('@/lib/docs-api', () => ({
  getDoc: vi.fn(async () => ({ id: 'd1', title: 'Runbook', content: 'body', contentHash: 'h1' })),
  updateDoc: vi.fn(),
}))
vi.mock('@/lib/workflows', () => ({
  getMembersCacheEntry: () => undefined,
  fetchMembersFresh: vi.fn(),
  invalidateMembersCache: vi.fn(),
}))

import DocEditPage from './page'
import { AppPermissionsProvider } from '@/components/layout/AppPermissionsProvider'
import { fetchMembersFresh } from '@/lib/workflows'
import { updateDoc } from '@/lib/docs-api'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

function members(role: string) {
  return [{ userId: 'u1', name: 'Me', email: 'm@x.io', avatarUrl: null, role, roles: [role], joinedAt: 'x' }]
}

function mount() {
  const ui = () => (
    <AppPermissionsProvider>
      <DocEditPage />
    </AppPermissionsProvider>
  )
  const view = render(ui())
  // The auth provider resolves the stored session after children's first effects.
  auth.accessToken = 't'
  auth.loading = false
  auth.user = { id: 'u1' }
  view.rerender(ui())
}

describe('Project Doc /edit opened directly (TP-143)', () => {
  beforeEach(() => {
    push.mockReset()
    auth.accessToken = null
    auth.loading = true
    auth.user = null
    vi.mocked(fetchMembersFresh).mockReset()
  })

  it('keeps an editor in the editor while the role is still loading', async () => {
    let resolve!: (m: unknown) => void
    vi.mocked(fetchMembersFresh).mockReturnValue(new Promise((r) => (resolve = r)) as never)
    mount()

    await waitFor(() => expect(fetchMembersFresh).toHaveBeenCalledWith('p1', 't'))
    expect(push).not.toHaveBeenCalled()

    resolve(members('CREATOR'))
    expect(await screen.findByRole('textbox')).toBeInTheDocument()
    expect(push).not.toHaveBeenCalled()
  })

  it('still sends a member who cannot edit back to the view, once', async () => {
    vi.mocked(fetchMembersFresh).mockResolvedValue(members('REVIEWER') as never)
    mount()

    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push).toHaveBeenCalledWith('/app/projects/p1/docs/d1')
  })
})

describe('Project Doc edit page save (TP-71)', () => {
  beforeEach(() => {
    push.mockReset()
    auth.accessToken = null
    auth.loading = true
    auth.user = null
    vi.mocked(fetchMembersFresh).mockReset()
    vi.mocked(updateDoc).mockReset()
  })

  it('saves through updateDoc with the held hash and returns to the doc', async () => {
    vi.mocked(fetchMembersFresh).mockResolvedValue(members('CREATOR') as never)
    vi.mocked(updateDoc).mockResolvedValue({ id: 'd1', title: 'Runbook', content: 'new', contentHash: 'h2' } as never)
    mount()

    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(push).toHaveBeenCalledWith('/app/projects/p1/docs/d1'))
    expect(updateDoc).toHaveBeenCalledWith('p1', 'd1', 'new', 't', 'h1')
  })
})

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/** Dispatches a native pointer event on `el` — the frame's board is mounted by
 * @cliangdev/creative-render's mountBoard, which wires its focal-drag/click detection with plain
 * addEventListener, not React's synthetic events, so a real DOM event is required (RTL's fireEvent
 * helpers cover click but not pointerdown/move/up with custom clientX/clientY). */
function dispatchPointer(el: Element, type: string, props: { clientX: number; clientY: number }) {
  const event = new Event(type) as Event & { pointerId?: number; clientX?: number; clientY?: number }
  Object.assign(event, { pointerId: 1, ...props })
  fireEvent(el, event)
}

vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiErrorMessage: (_err: unknown, fallback: string) => fallback,
}))

const { pushSpy, toastSpy, mockCan } = vi.hoisted(() => ({
  pushSpy: vi.fn(),
  toastSpy: vi.fn(),
  mockCan: vi.fn((_cap?: string) => true),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushSpy }) }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: toastSpy }) }))
const { isDesktop } = vi.hoisted(() => ({ isDesktop: vi.fn(() => false) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: (cap: string) => mockCan(cap),
  usePermissions: () => ({ role: 'ADMIN', loading: false, can: mockCan, refresh: vi.fn() }),
}))

import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api'
import { CreativeEditor } from './CreativeEditor'
import type { Creative } from './types'
import type { BrandKit } from '@/components/marketing/brand/types'

const KIT: BrandKit = {
  id: 'kit-1',
  projectId: 'proj-1',
  slug: 'default',
  name: 'Default',
  isDefault: true,
  tokens: { accent: '#3366FF' },
  fontFamily: null,
  fontUrl: null,
  markUrl: null,
  wordmarkDarkUrl: null,
  wordmarkLightUrl: null,
  badgeUrl: null,
  ctaClaim: null,
  accentPhraseRequired: false,
  copyRules: [
    { id: 'no-exclaim', pattern: '!', message: 'No exclamation marks.', fields: ['headline', 'body'] },
  ],
  approvedLines: [],
  enabledPlacements: ['4x5'],
  knowledgePagePath: 'marketing/brand.md',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const SECOND_KIT: BrandKit = {
  ...KIT,
  id: 'kit-2',
  name: 'Second brand',
  isDefault: false,
  tokens: { accent: '#2F6FD0' },
}

const REGISTRY = {
  layouts: { stacked: { themes: ['dark', 'light'] } },
  placements: [
    { key: '4x5', label: '4:5 Instagram feed', platform: 'instagram', width: 1080, height: 1350, default: true },
  ],
}

function creative(overrides: Partial<Creative> = {}): Creative {
  return {
    id: 'cr-1',
    projectId: 'proj-1',
    brandKitId: 'kit-1',
    number: 12,
    variantLetter: 'a',
    displayId: '12a',
    parentCreativeId: null,
    name: 'Paste a link',
    state: 'DRAFT',
    kind: 'STILL',
    layout: 'stacked',
    theme: 'dark',
    photoId: null,
    photoUrl: null,
    focalOverride: null,
    headline: 'Original headline',
    body: 'Original body',
    caption: 'Caption',
    altText: 'Alt text',
    placements: [],
    sequenceKind: null,
    sequence: [],
    carouselRatio: null,
    typeOverrides: {},
    lockup: 'plain',
    layoutOverrides: null,
    version: 3,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

interface TestPhoto {
  id: string
  label: string | null
  url: string
}

function photo(overrides: Partial<TestPhoto> & { id: string }): TestPhoto & Record<string, unknown> {
  return {
    label: overrides.id,
    url: `https://storage.example/${overrides.id}.jpg`,
    projectId: 'proj-1',
    contentType: 'image/jpeg',
    sizeBytes: 1,
    width: 10,
    height: 10,
    aiGenerated: false,
    checked: true,
    blocked: false,
    focal: {},
    uploadStatus: 'UPLOADED',
    warnings: [],
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function mockGetsFor(activeCreative: Creative, kits: BrandKit[] = [KIT], photos: ReturnType<typeof photo>[] = []) {
  ;(apiGet as Mock).mockImplementation((path: string) => {
    if (path.includes('/creative-registry')) return Promise.resolve(REGISTRY)
    if (path.includes('/brand-kits')) return Promise.resolve(kits)
    if (path.includes('/readiness')) return Promise.resolve({ ready: false, items: [] })
    const singlePhoto = path.match(/\/marketing\/photos\/([^/?]+)$/)
    if (singlePhoto) {
      const found = photos.find((p) => p.id === singlePhoto[1])
      return found ? Promise.resolve(found) : Promise.reject(new Error(`no such photo ${singlePhoto[1]}`))
    }
    if (path.match(/\/marketing\/photos(\?|$)/)) return Promise.resolve(photos)
    if (path.endsWith(`/creatives/${activeCreative.id}`)) return Promise.resolve(activeCreative)
    return Promise.reject(new Error(`unexpected GET ${path}`))
  })
}

describe('CreativeEditor below md (AC-P0-5.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    mockCan.mockReturnValue(true)
    isDesktop.mockReturnValue(false)
  })

  it('shows the preview and the notice with no edit controls', async () => {
    mockGetsFor(creative())
    render(<CreativeEditor projectId="proj-1" creativeId="cr-1" token="tok" />)
    expect(await screen.findByTestId('placement-board-4x5')).toBeInTheDocument()
    expect(screen.getByText(/best edited on desktop/i)).toBeInTheDocument()
    expect(screen.queryByLabelText('Headline')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save as variant' })).not.toBeInTheDocument()
  })

  it('opens the full-size viewer on a plain tap of a placement', async () => {
    mockGetsFor(creative())
    render(<CreativeEditor projectId="proj-1" creativeId="cr-1" token="tok" />)
    await screen.findByTestId('placement-board-4x5')
    fireEvent.click(screen.getByRole('button', { name: /View 4:5 Instagram feed full size/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('4:5 Instagram feed')).toBeInTheDocument()
  })

  it('still renders the editor on desktop', async () => {
    isDesktop.mockReturnValue(true)
    mockGetsFor(creative())
    render(<CreativeEditor projectId="proj-1" creativeId="cr-1" token="tok" />)
    expect(await screen.findByLabelText('Headline')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.queryByText(/best edited on desktop/i)).not.toBeInTheDocument()
  })
})

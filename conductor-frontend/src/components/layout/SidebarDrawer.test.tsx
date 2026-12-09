import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { useState } from 'react'

let mockPathname = '/app/projects/proj-1/settings/members'
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/api', () => ({ apiGet: vi.fn().mockResolvedValue([]) }))

const state = { isOpen: false, close: vi.fn() }
vi.mock('@/contexts/SidebarContext', () => ({
  useSidebar: () => ({
    isOpen: state.isOpen,
    toggleSidebar: vi.fn(),
    closeSidebar: state.close,
    sidebarWidth: 240,
    setSidebarWidth: vi.fn(),
    sidebarCollapsed: false,
    setSidebarCollapsed: vi.fn(),
    paletteOpen: false,
    setPaletteOpen: vi.fn(),
  }),
}))
vi.mock('@/contexts/ProjectContext', () => ({
  useProject: () => ({
    projects: [{ id: 'proj-1', name: 'Test Workspace' }],
    activeProject: { id: 'proj-1', name: 'Test Workspace' },
    setActiveProject: vi.fn(),
  }),
}))
vi.mock('@/contexts/EditorChromeContext', () => ({ useEditorChrome: () => ({ fullscreen: false }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u', name: 'T U', email: 'e@x.io' }, accessToken: 't', signOut: vi.fn() }),
}))
vi.mock('@/contexts/PermissionsContext', () => ({
  usePermissions: () => ({ role: 'ADMIN', loading: false, can: () => true, refresh: vi.fn() }),
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light', setTheme: vi.fn() }) }))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
  DropdownMenuLabel: () => null,
  DropdownMenuSeparator: () => null,
}))

import { Sidebar } from './Sidebar'

function Harness() {
  const [open, setOpen] = useState(false)
  // eslint-disable-next-line react-hooks/immutability -- test harness feeds the mocked context
  state.isOpen = open
  state.close.mockImplementation(() => setOpen(false))
  return (
    <>
      <button onClick={() => setOpen(true)}>Open menu</button>
      <Sidebar />
    </>
  )
}

function openDrawer() {
  const btn = screen.getByRole('button', { name: 'Open menu' })
  btn.focus()
  fireEvent.click(btn)
  return btn
}

describe('Sidebar mobile drawer', () => {
  beforeEach(() => {
    mockPathname = '/app/projects/proj-1/settings/members'
  })

  it('has every desktop sidebar link and tapping one closes the drawer', () => {
    render(<Harness />)
    const desktop = document.querySelector('aside.hidden') as HTMLElement
    const desktopLinks = within(desktop).getAllByRole('link').map((a) => a.getAttribute('href'))
    openDrawer()
    const drawer = screen.getByRole('dialog', { name: 'Navigation' })
    const drawerLinks = within(drawer).getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(desktopLinks.length).toBeGreaterThan(0)
    expect(drawerLinks).toEqual(desktopLinks)
    fireEvent.click(within(drawer).getAllByRole('link')[0])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes on backdrop tap and returns focus to the menu button', () => {
    render(<Harness />)
    const btn = openDrawer()
    fireEvent.click(screen.getByTestId('drawer-backdrop'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(btn).toHaveFocus()
  })

  it('closes on Escape and returns focus to the menu button', () => {
    render(<Harness />)
    const btn = openDrawer()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(btn).toHaveFocus()
  })

  it('ignores keys from outside the panel (portaled dialogs and menus) and already-handled keys', () => {
    render(<Harness />)
    openDrawer()
    const drawer = screen.getByRole('dialog')
    const outside = drawer.parentElement as HTMLElement
    const items = drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
    const last = items[items.length - 1]
    last.focus()
    fireEvent.keyDown(outside, { key: 'Tab' })
    expect(last).toHaveFocus()
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    const prevent = (e: Event) => e.preventDefault()
    last.addEventListener('keydown', prevent)
    fireEvent.keyDown(last, { key: 'Escape' })
    last.removeEventListener('keydown', prevent)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('traps focus inside the drawer on Tab', () => {
    render(<Harness />)
    openDrawer()
    const drawer = screen.getByRole('dialog')
    const items = drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
    const last = items[items.length - 1]
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(items[0]).toHaveFocus()
  })
})

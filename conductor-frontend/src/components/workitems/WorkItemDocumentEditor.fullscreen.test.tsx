import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

// The app's fullscreen hides the sidebar and the page never navigates when the editor closes, so unmounting the
// editor has to switch it off (and must not touch it when it was never on).
const chrome = { fullscreen: false, setFullscreen: vi.fn() }
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({ useEditorChrome: () => chrome }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}))
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(), apiPut: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

function open() {
  return render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="proj-1" workItemId="wi-1" documentId="doc-1" userId="user-1" filename="notes.md" token="t"
        initialContent="original" initialHash="hash-1" onSaved={vi.fn()} onCancel={vi.fn()}
      />
    </ToastProvider>
  )
}

describe('Work Item document editor: fullscreen when it unmounts', () => {
  beforeEach(() => { chrome.setFullscreen.mockClear() })

  it('turns fullscreen off when the editor closes while fullscreen is on', () => {
    chrome.fullscreen = true
    const { unmount } = open()
    expect(chrome.setFullscreen).not.toHaveBeenCalled()
    unmount()
    expect(chrome.setFullscreen).toHaveBeenCalledWith(false)
  })

  it('leaves fullscreen alone when it was off', () => {
    chrome.fullscreen = false
    open().unmount()
    expect(chrome.setFullscreen).not.toHaveBeenCalled()
  })
})

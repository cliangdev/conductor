import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Monaco cannot run in jsdom: the stand-in shows the props the app gives it and edits like a code editor does,
// reporting "\n" line endings whatever the text had (as Monaco's model may).
vi.mock('@monaco-editor/react', () => ({
  default: (props: { language: string; theme: string; value: string; onChange: (v: string) => void; options?: { ariaLabel?: string; readOnly?: boolean } }) => (
    <textarea
      data-testid="monaco"
      data-language={props.language}
      data-theme={props.theme}
      aria-label={props.options?.ariaLabel}
      readOnly={props.options?.readOnly}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value.replace(/\r\n/g, '\n'))}
    />
  ),
}))

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.mock('@/components/markdown/MarkdownRenderer', () => ({ MarkdownRenderer: () => null }))

let resolvedTheme: string | undefined = 'light'
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme }) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
let fullscreen = false
const setFullscreen = vi.fn()
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen, setFullscreen }),
}))
const apiPut = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPut: (...args: unknown[]) => apiPut(...args),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { HtmlSourceEditor, applyLineEnding, detectLineEnding, monacoTheme, tabFocusShortcut } from './HtmlSourceEditor'
import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'

const CRLF_HTML =
  '<!doctype html>\r\n<html lang="fr">\r\n<head><title>Café ☕ 日本</title></head>\r\n' +
  '<body><p>&lt;b&gt; &amp; &copy; naïve</p>\r\n<script>if (1 < 2) { alert("é") }</script>\r\n</body></html>'

function renderEditor(filename: string, initialContent: string, contentType = 'text/html') {
  return render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="p1" workItemId="w1" documentId="d1" filename={filename} contentType={contentType} token="tok"
        initialContent={initialContent} initialHash="h1" onSaved={vi.fn()} onCancel={vi.fn()}
      />
    </ToastProvider>,
  )
}

beforeEach(() => {
  apiPut.mockReset()
  apiPut.mockResolvedValue({ contentHash: 'h2' })
  setFullscreen.mockReset()
  fullscreen = false
  resolvedTheme = 'light'
  cleanup()
})

describe('line ending helpers', () => {
  it('detects CRLF and LF from the text', () => {
    expect(detectLineEnding('a\r\nb\r\nc')).toBe('\r\n')
    expect(detectLineEnding('a\nb\nc')).toBe('\n')
    expect(detectLineEnding('no breaks')).toBe('\n')
  })

  it('goes with the majority of line breaks when they are mixed', () => {
    expect(detectLineEnding('a\r\nb\r\nc\nd')).toBe('\r\n')
    expect(detectLineEnding('a\nb\nc\r\nd')).toBe('\n')
  })

  it('puts the original line ending back on text that Monaco reports with LF', () => {
    expect(applyLineEnding('a\nb\nc', '\r\n')).toBe('a\r\nb\r\nc')
    expect(applyLineEnding('a\r\nb\nc', '\n')).toBe('a\nb\nc')
  })
})

describe('HtmlSourceEditor', () => {
  it('opens Monaco as html, dark in dark mode (TP-15)', async () => {
    resolvedTheme = 'dark'
    render(<HtmlSourceEditor value="<p>x</p>" onChange={vi.fn()} label="HTML source of prd.html" />)
    const editor = await screen.findByTestId('monaco')
    expect(editor).toHaveAttribute('data-language', 'html')
    expect(editor).toHaveAttribute('data-theme', 'vs-dark')
  })

  it('uses the light theme in light mode (TP-15)', async () => {
    resolvedTheme = 'light'
    render(<HtmlSourceEditor value="<p>x</p>" onChange={vi.fn()} label="HTML source of prd.html" />)
    expect(await screen.findByTestId('monaco')).toHaveAttribute('data-theme', 'vs')
  })

  it('falls back to dark before the theme is known', () => {
    expect(monacoTheme(undefined)).toBe('vs-dark')
    expect(monacoTheme('system')).toBe('vs-dark')
  })

  it('names the editor for assistive technology and says how Tab leaves it', async () => {
    render(<HtmlSourceEditor value="" onChange={vi.fn()} label="HTML source of prd.html" />)
    expect(await screen.findByLabelText('HTML source of prd.html')).toBeInTheDocument()
    expect(screen.getByText(/Press Ctrl\+M to/)).toBeInTheDocument()
  })

  it('names Ctrl+Shift+M as the Tab shortcut on a Mac, Ctrl+M elsewhere', async () => {
    expect(tabFocusShortcut(false)).toBe('Ctrl+M')
    expect(tabFocusShortcut(true)).toBe('Ctrl+Shift+M')
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<HtmlSourceEditor value="" onChange={vi.fn()} label="HTML source of prd.html" />)
    expect(await screen.findByText(/Press Ctrl\+Shift\+M to/)).toBeInTheDocument()
    platform.mockRestore()
  })
})

describe('WorkItemDocumentEditor with an HTML document', () => {
  it('opens prd.html in the HTML source editor, not the Markdown textarea (TP-15)', async () => {
    renderEditor('prd.html', '<h1>Hi</h1>')
    expect(await screen.findByTestId('monaco')).toHaveAttribute('data-language', 'html')
    expect(screen.queryByPlaceholderText('Write markdown here…')).toBeNull()
  })

  it('saves CRLF, non-ASCII HTML opened and saved without edits as an identical body (TP-68)', async () => {
    renderEditor('prd.html', CRLF_HTML)
    await screen.findByTestId('monaco')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    const [url, body, , headers] = apiPut.mock.calls[0]
    expect(url).toBe('/api/v2/projects/p1/work-items/w1/documents/prd.html')
    expect(body).toEqual({ content: CRLF_HTML, contentType: 'text/html', baseContentHash: 'h1', documentId: 'd1' })
    expect(headers).toEqual({ 'X-Conductor-Client': 'web' })
  })

  it('keeps the CRLF line endings on an edit that Monaco reports with LF (TP-68)', async () => {
    renderEditor('prd.html', 'a\r\nb\r\n')
    const editor = await screen.findByTestId('monaco')
    fireEvent.change(editor, { target: { value: 'a\nb\nc\n' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    expect(apiPut.mock.calls[0][1].content).toBe('a\r\nb\r\nc\r\n')
  })

  it('treats a .md file stored as text/html as HTML', async () => {
    renderEditor('notes.md', '<p>x</p>', 'text/html')
    expect(await screen.findByTestId('monaco')).toBeInTheDocument()
  })

  it('still saves a Markdown document as text/markdown', async () => {
    renderEditor('prd.md', '# Hi', 'text/markdown')
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    expect(apiPut.mock.calls[0][1].contentType).toBe('text/markdown')
  })
})

describe('WorkItemDocumentEditor and app fullscreen (COND-181)', () => {
  it('turns fullscreen off when it goes away while fullscreen was on', () => {
    fullscreen = true
    const { unmount } = renderEditor('prd.html', '<p>x</p>')
    expect(setFullscreen).not.toHaveBeenCalled()
    unmount()
    expect(setFullscreen).toHaveBeenCalledWith(false)
  })

  it('leaves fullscreen alone when it was not on', () => {
    const { unmount } = renderEditor('prd.md', '# x', 'text/markdown')
    unmount()
    expect(setFullscreen).not.toHaveBeenCalled()
  })
})

describe('saving an HTML document (COND-167)', () => {
  it('the source takes no typing until the save returns', async () => {
    let refuse!: (e: unknown) => void
    apiPut.mockImplementation(() => new Promise((_, reject) => { refuse = reject }))
    renderEditor('prd.html', '<p>x</p>')
    const source = await screen.findByTestId('monaco')
    expect(source).not.toHaveAttribute('readonly')
    fireEvent.change(source, { target: { value: '<p>y</p>' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(source).toHaveAttribute('readonly')
    refuse(new Error('offline'))
    await waitFor(() => expect(source).not.toHaveAttribute('readonly'))
    expect(source).toHaveValue('<p>y</p>')
  })
})

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const apiGet = vi.fn()
const apiPost = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPost: (...a: unknown[]) => apiPost(...a),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/components/ui/toast', () => ({ toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('@/components/comments/useCommentDeepLink', () => ({
  useCommentDeepLink: () => ({ focusCommentId: null, clear: vi.fn() }),
}))

import { useWorkItemDocuments } from './useWorkItemDocuments'

function setup() {
  const onDocumentsChanged = vi.fn()
  const hook = renderHook(() => useWorkItemDocuments({
    projectId: 'p1', issueId: 'wi-1', accessToken: 't', issue: null, comments: [], commentsLoading: false,
    activeTab: 'doc-1', setActiveTab: vi.fn(), onDocumentsChanged,
  }))
  return { hook, onDocumentsChanged }
}

describe('renaming a document (COND-193)', () => {
  beforeEach(() => {
    apiGet.mockReset().mockResolvedValue([{ id: 'doc-1', filename: 'log.md', pastFilenames: ['notes.md'], contentType: 'text/markdown' }])
    apiPost.mockReset().mockResolvedValue({})
  })

  it('refreshes what depends on the filenames (reviewers\' stale flags) after a rename', async () => {
    const { hook, onDocumentsChanged } = setup()
    await waitFor(() => expect(hook.result.current.documentsLoading).toBe(false))
    expect(onDocumentsChanged).not.toHaveBeenCalled()

    await act(async () => { await hook.result.current.renameDocument('doc-1', 'log.md') })

    expect(apiPost).toHaveBeenCalledWith('/api/v2/projects/p1/work-items/wi-1/documents/doc-1/rename', { filename: 'log.md' }, 't', { 'X-Conductor-Client': 'web' })
    expect(onDocumentsChanged).toHaveBeenCalledTimes(1)
  })

  it('does not refresh when the rename was refused', async () => {
    apiPost.mockRejectedValueOnce(Object.assign(new Error('taken'), { status: 409 }))
    const { hook, onDocumentsChanged } = setup()
    await waitFor(() => expect(hook.result.current.documentsLoading).toBe(false))

    await act(async () => { await expect(hook.result.current.renameDocument('doc-1', 'x.md')).rejects.toMatchObject({ nameTaken: true }) })

    expect(onDocumentsChanged).not.toHaveBeenCalled()
  })
})

describe('the open document changed under the reader', () => {
  it('reads the reviewers\' stale flags again after an accepted suggestion or an agent edit (COND-167)', async () => {
    apiGet.mockReset().mockImplementation((url: string) => Promise.resolve(url.endsWith('/documents')
      ? [{ id: 'doc-1', filename: 'log.md', contentType: 'text/markdown' }]
      : { id: 'doc-1', filename: 'log.md', contentType: 'text/markdown', content: 'new', contentHash: 'h2' }))
    const { hook, onDocumentsChanged } = setup()
    await waitFor(() => expect(hook.result.current.selectedDoc?.content).toBe('new'))
    expect(onDocumentsChanged).not.toHaveBeenCalled()

    await act(async () => { await hook.result.current.reloadSelectedDocument() })

    expect(onDocumentsChanged).toHaveBeenCalledTimes(1)
  })
})

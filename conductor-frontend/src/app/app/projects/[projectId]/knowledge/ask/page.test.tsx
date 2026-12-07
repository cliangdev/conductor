import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import type { ConversationMessage } from '@/lib/conversations-api'

const replace = vi.fn()
const push = vi.fn()
let searchParams = new URLSearchParams()

vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
  useRouter: () => ({ replace, push }),
  useSearchParams: () => searchParams,
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'tok' }),
}))

const mockListAgents = vi.fn()
const mockListCreds = vi.fn()
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  listAgents: (...a: unknown[]) => mockListAgents(...a),
  listProviderCredentialStatuses: (...a: unknown[]) => mockListCreds(...a),
}))

const mockCreate = vi.fn()
const mockPost = vi.fn()
const mockList = vi.fn()
vi.mock('@/lib/conversations-api', () => ({
  createConversation: (...a: unknown[]) => mockCreate(...a),
  postMessage: (...a: unknown[]) => mockPost(...a),
  listMessages: (...a: unknown[]) => mockList(...a),
}))

import KnowledgeAskPage from './page'

function msg(over: Partial<ConversationMessage>): ConversationMessage {
  return {
    id: 'm',
    role: 'ASSISTANT',
    content: '',
    status: 'COMPLETED',
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  }
}

async function renderReady() {
  render(<KnowledgeAskPage />)
  await screen.findByLabelText('Message')
}

function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: /send/i }))
}

describe('Knowledge Ask page', () => {
  beforeEach(() => {
    replace.mockClear()
    push.mockClear()
    mockCreate.mockReset()
    mockPost.mockReset()
    mockList.mockReset()
    searchParams = new URLSearchParams()
    mockListAgents.mockResolvedValue([{ slug: 'wiki' }])
    mockListCreds.mockResolvedValue([{ provider: 'claude', configured: true }])
    mockCreate.mockResolvedValue({ id: 'c1' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('points to Home when Knowledge is not enabled', async () => {
    mockListAgents.mockResolvedValue([{ slug: 'ceo' }])
    render(<KnowledgeAskPage />)
    expect(await screen.findByText(/enable knowledge on home/i)).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
  })

  it('hints at AI Providers when no claude key is configured', async () => {
    mockListCreds.mockResolvedValue([])
    await renderReady()
    expect(await screen.findByRole('link', { name: /ai providers/i })).toHaveAttribute(
      'href',
      '/app/projects/proj-1/settings/providers',
    )
  })

  it('sends a question, creates the conversation, and renders the completed answer with page links', async () => {
    mockPost.mockResolvedValue({
      userMessage: msg({ id: 'u1', role: 'USER', content: 'How do we deploy?' }),
      assistantMessage: msg({ id: 'a1', content: 'See `engineering/deploy.md` for the steps.' }),
    })
    await renderReady()
    ask('How do we deploy?')

    expect(await screen.findByText(/for the steps/)).toBeInTheDocument()
    expect(mockCreate).toHaveBeenCalledWith('proj-1', 'tok', 'wiki')
    expect(mockPost).toHaveBeenCalledWith('proj-1', 'c1', 'How do we deploy?', 'tok')
    expect(replace).toHaveBeenCalledWith('/app/projects/proj-1/knowledge/ask?c=c1')

    fireEvent.click(screen.getByRole('link', { name: 'engineering/deploy.md' }))
    expect(push).toHaveBeenCalledWith('/app/projects/proj-1/knowledge/page?path=engineering%2Fdeploy.md')
  })

  it('polls while the reply is PENDING and shows it once completed', async () => {
    mockPost.mockResolvedValue({
      userMessage: msg({ id: 'u1', role: 'USER', content: 'Q' }),
      assistantMessage: msg({ id: 'a1', status: 'PENDING' }),
    })
    mockList.mockResolvedValue([
      msg({ id: 'u1', role: 'USER', content: 'Q' }),
      msg({ id: 'a1', content: 'Final answer' }),
    ])
    await renderReady()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ask('Q')

    expect(await screen.findByRole('status')).toHaveTextContent(/thinking/i)
    expect(screen.getByLabelText('Message')).toBeDisabled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(mockList).toHaveBeenCalledWith('proj-1', 'c1', 'tok')
    expect(await screen.findByText('Final answer')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).not.toBeDisabled()
  })

  it('shows a still-answering notice on 409 and keeps the draft', async () => {
    mockPost.mockRejectedValue(Object.assign(new Error('busy'), { status: 409 }))
    await renderReady()
    ask('Another one')

    expect(await screen.findByText(/still answering/i)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Another one'))
  })

  it('renders a failed turn as an error state', async () => {
    mockPost.mockResolvedValue({
      userMessage: msg({ id: 'u1', role: 'USER', content: 'Q' }),
      assistantMessage: msg({ id: 'a1', status: 'FAILED', errorReason: 'no credential' }),
    })
    await renderReady()
    ask('Q')

    expect(await screen.findByText(/this answer failed: no credential/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).not.toBeDisabled()
  })

  it('resumes a conversation from ?c= and New chat clears it', async () => {
    searchParams = new URLSearchParams('c=c9')
    mockList.mockResolvedValue([
      msg({ id: 'u1', role: 'USER', content: 'Earlier question' }),
      msg({ id: 'a1', content: 'Earlier answer' }),
    ])
    render(<KnowledgeAskPage />)

    expect(await screen.findByText('Earlier answer')).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledWith('proj-1', 'c9', 'tok')

    fireEvent.click(screen.getByRole('button', { name: /new chat/i }))
    expect(replace).toHaveBeenCalledWith('/app/projects/proj-1/knowledge/ask')
    expect(screen.queryByText('Earlier answer')).not.toBeInTheDocument()
  })
})

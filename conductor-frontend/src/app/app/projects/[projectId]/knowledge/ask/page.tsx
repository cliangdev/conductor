'use client'

import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { InfoIcon, MessageSquareIcon, PlusIcon, SendIcon } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { apiErrorMessage, listAgents, listProviderCredentialStatuses, type ApiError } from '@/lib/api'
import {
  createConversation,
  listMessages,
  postMessage,
  type ConversationMessage,
} from '@/lib/conversations-api'
import { KNOWLEDGE_LIBRARIAN_SLUG } from '@/lib/knowledge-api'
import { cn } from '@/lib/utils'

export const dynamic = 'force-dynamic'

const WIKI_AGENT_SLUG = 'wiki'
const POLL_INTERVAL_MS = 3000

const SUGGESTED_QUESTIONS = [
  'What are the main areas this wiki covers?',
  'What decisions have we made recently, and why?',
  'What should a new teammate read first?',
]

/** Wiki page paths in a reply (inline code like `engineering/architecture.md`) become markdown links;
 *  MarkdownRenderer's `onWikiLink` then routes them in-app. A pure string rewrite of model output into
 *  markdown the renderer already sanitizes — no raw HTML is ever injected. */
function linkifyPagePaths(content: string): string {
  return content.replace(/(?<!`)`([A-Za-z0-9_][A-Za-z0-9_./-]*\.md)`(?!`)/g, '[`$1`](/$1)')
}

function AskContent() {
  const { projectId } = useParams<{ projectId: string }>()
  const { accessToken } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const urlConversationId = searchParams.get('c')

  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [claudeMissing, setClaudeMissing] = useState(false)
  const [conversationId, setConversationId] = useState<string | null>(urlConversationId)
  const [messages, setMessages] = useState<ConversationMessage[]>([])
  const [loadingHistory, setLoadingHistory] = useState(Boolean(urlConversationId))
  const [sending, setSending] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // A conversation id we created ourselves: skip the history load the URL change would trigger.
  const ownedConversationRef = useRef<string | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const lastMessage = messages[messages.length - 1]
  const assistantPending = lastMessage?.role === 'ASSISTANT' && lastMessage.status === 'PENDING'
  const busy = sending || assistantPending

  // Is Knowledge enabled? The librarian/wiki agents exist only once enabling provisioned them, and
  // listAgents is a plain membership read — works for every role (see knowledge/page.tsx).
  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    listAgents(projectId, accessToken)
      .then((agents) => {
        if (cancelled) return
        setEnabled(agents.some((a) => a.slug === WIKI_AGENT_SLUG || a.slug === KNOWLEDGE_LIBRARIAN_SLUG))
      })
      .catch(() => {
        if (!cancelled) setEnabled(false)
      })
    return () => {
      cancelled = true
    }
  }, [accessToken, projectId])

  // The wiki agent runs on the API runtime, so it needs a `claude` API key.
  useEffect(() => {
    if (!accessToken) return
    let cancelled = false
    listProviderCredentialStatuses(projectId, accessToken)
      .then((statuses) => {
        if (!cancelled) setClaudeMissing(!statuses.some((s) => s.provider === 'claude' && s.configured))
      })
      .catch(() => {
        /* best effort: the hint is optional */
      })
    return () => {
      cancelled = true
    }
  }, [accessToken, projectId])

  // Resume a conversation from ?c= (reload / shared link).
  useEffect(() => {
    if (!accessToken) return
    if (!urlConversationId) {
      setConversationId(null)
      setMessages([])
      setLoadingHistory(false)
      return
    }
    if (ownedConversationRef.current === urlConversationId) return
    let cancelled = false
    setConversationId(urlConversationId)
    setLoadingHistory(true)
    listMessages(projectId, urlConversationId, accessToken)
      .then((items) => {
        if (!cancelled) setMessages(items)
      })
      .catch((err) => {
        if (cancelled) return
        setError(apiErrorMessage(err, 'Could not load this conversation'))
        setConversationId(null)
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false)
      })
    return () => {
      cancelled = true
    }
  }, [accessToken, projectId, urlConversationId])

  // A reply that outlived the 90s POST budget finishes in the background — poll for it, but only
  // while the tab is visible (same skip-when-hidden approach as KnowledgeRailFooter).
  useEffect(() => {
    if (!accessToken || !conversationId || !assistantPending) return
    let cancelled = false
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      listMessages(projectId, conversationId, accessToken)
        .then((items) => {
          if (!cancelled) setMessages(items)
        })
        .catch(() => {
          /* transient: try again on the next tick */
        })
    }, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [accessToken, projectId, conversationId, assistantPending])

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages, sending])

  const send = useCallback(
    async (text: string) => {
      const content = text.trim()
      if (!accessToken || !content || busy) return
      setError(null)
      setNotice(null)
      setSending(true)
      const optimistic: ConversationMessage = {
        id: `pending-user-${Date.now()}`,
        role: 'USER',
        content,
        status: 'COMPLETED',
        createdAt: new Date().toISOString(),
      }
      setMessages((prev) => [...prev, optimistic])
      setDraft('')
      try {
        let id = conversationId
        if (!id) {
          const created = await createConversation(projectId, accessToken, WIKI_AGENT_SLUG)
          id = created.id
          ownedConversationRef.current = id
          setConversationId(id)
          router.replace(`/app/projects/${projectId}/knowledge/ask?c=${encodeURIComponent(id)}`)
        }
        const res = await postMessage(projectId, id, content, accessToken)
        setMessages((prev) => [...prev.filter((m) => m.id !== optimistic.id), res.userMessage, res.assistantMessage])
      } catch (err) {
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id))
        if ((err as Partial<ApiError>).status === 409) {
          setNotice('Still answering your previous question — give it a moment, then try again.')
          setDraft(content)
        } else {
          setError(apiErrorMessage(err, 'Could not send your message'))
          setDraft(content)
        }
      } finally {
        setSending(false)
      }
    },
    [accessToken, busy, conversationId, projectId, router],
  )

  function newChat() {
    ownedConversationRef.current = null
    setConversationId(null)
    setMessages([])
    setError(null)
    setNotice(null)
    setDraft('')
    router.replace(`/app/projects/${projectId}/knowledge/ask`)
  }

  function openPage(path: string) {
    router.push(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(path)}`)
  }

  if (enabled === null) {
    return (
      <div className="h-full px-4 sm:px-6 lg:px-8 py-6">
        <div className="max-w-[45rem] mx-auto space-y-3">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-20 w-full" />
        </div>
      </div>
    )
  }

  if (!enabled) {
    return (
      <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
        <div className="max-w-[45rem] mx-auto">
          <h1 className="text-xl font-semibold text-foreground">Ask</h1>
          <p className="text-sm text-muted-foreground mt-2">
            Ask needs Knowledge to be enabled.{' '}
            <Link href={`/app/projects/${projectId}/knowledge`} className="text-primary hover:underline">
              Enable Knowledge on Home
            </Link>{' '}
            to start asking the wiki questions.
          </p>
        </div>
      </div>
    )
  }

  const empty = messages.length === 0 && !loadingHistory

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 sm:px-6 lg:px-8 pt-6 pb-3 border-b border-border">
        <div className="max-w-[45rem] mx-auto flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Ask</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Answers come only from the wiki and agent memory, with the pages they used.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={newChat} disabled={busy || messages.length === 0}>
            <PlusIcon className="h-3.5 w-3.5" />
            New chat
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-4">
        <div className="max-w-[45rem] mx-auto space-y-4">
          {claudeMissing && (
            <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-2 text-xs text-muted-foreground">
              <InfoIcon className="h-3.5 w-3.5 shrink-0" />
              <span>Ask needs a Claude API key to answer.</span>
              <Link
                href={`/app/projects/${projectId}/settings/providers`}
                className="ml-auto shrink-0 text-primary hover:underline"
              >
                Settings → AI Providers
              </Link>
            </div>
          )}

          {loadingHistory && <Skeleton className="h-16 w-full" />}

          {empty && (
            <div className="py-8 text-center">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-muted">
                <MessageSquareIcon className="h-6 w-6 text-muted-foreground" />
              </div>
              <h2 className="text-base font-semibold text-foreground">Ask the wiki</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Ask about anything your team has written down. If it isn&apos;t documented, I&apos;ll say so.
              </p>
              <div className="mt-4 flex flex-col items-center gap-2">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void send(q)}
                    disabled={busy}
                    className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-sidebar-hover transition-colors disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={cn('flex', m.role === 'USER' ? 'justify-end' : 'justify-start')}>
              {m.role === 'USER' ? (
                <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-primary/10 px-3 py-2 text-sm text-foreground">
                  {m.content}
                </div>
              ) : m.status === 'PENDING' ? (
                <div role="status" className="text-sm text-muted-foreground animate-pulse">
                  Thinking…
                </div>
              ) : m.status === 'FAILED' ? (
                <Alert variant="destructive" className="text-sm">
                  This answer failed{m.errorReason ? `: ${m.errorReason}` : '.'} Try asking again.
                </Alert>
              ) : (
                <div className="max-w-full text-sm text-foreground">
                  <MarkdownRenderer content={linkifyPagePaths(m.content)} onWikiLink={openPage} />
                </div>
              )}
            </div>
          ))}

          {sending && !assistantPending && (
            <div role="status" className="text-sm text-muted-foreground animate-pulse">
              Thinking…
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="border-t border-border px-4 sm:px-6 lg:px-8 py-3">
        <div className="max-w-[45rem] mx-auto space-y-2">
          {notice && <Alert variant="warning" className="text-xs">{notice}</Alert>}
          {error && <Alert variant="destructive" className="text-xs">{error}</Alert>}
          <div className="flex items-end gap-2">
            <Textarea
              aria-label="Message"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send(draft)
                }
              }}
              disabled={busy}
              maxLength={8000}
              rows={2}
              placeholder="Ask a question…"
              className="min-h-[2.5rem] resize-none"
            />
            <Button onClick={() => void send(draft)} disabled={busy || !draft.trim()}>
              <SendIcon className="h-3.5 w-3.5" />
              Send
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function KnowledgeAskPage() {
  return (
    <Suspense fallback={null}>
      <AskContent />
    </Suspense>
  )
}

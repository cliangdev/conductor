'use client'

export const dynamic = 'force-dynamic'

import { Suspense, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle2 } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/contexts/AuthContext'
import { apiPost, type ApiError } from '@/lib/api'
import { loginUrlFor } from '@/lib/safe-next'
import {
  GITHUB_CALLBACK_MISSING,
  GITHUB_CALLBACK_REQUESTED,
  githubCallbackMessage,
} from './messages'

interface CompleteResponse {
  projectId: string
  accountLogin?: string | null
}

type PageState =
  | { status: 'loading' }
  | { status: 'success'; projectId: string; accountLogin?: string | null }
  | { status: 'error'; message: string }

/**
 * GitHub sends the browser here after an install (the App's Callback URL). The page proves who is
 * finishing it by posting what GitHub sent, with the signed-in user's token, to the backend, which
 * checks the `state` belongs to this user. Nothing is bound by the redirect itself.
 */
function GithubCallback() {
  const router = useRouter()
  const params = useSearchParams()
  const { user, accessToken, loading: authLoading } = useAuth()
  const [pageState, setPageState] = useState<PageState>({ status: 'loading' })
  const startedRef = useRef(false)

  const installationId = params.get('installation_id')
  const state = params.get('state')
  const code = params.get('code')
  const setupAction = params.get('setup_action')

  // Nothing to complete: GitHub sent no installation (an org-owner request is pending) or no state.
  const earlyMessage =
    !installationId && setupAction === 'request'
      ? GITHUB_CALLBACK_REQUESTED
      : !installationId || !state
        ? GITHUB_CALLBACK_MISSING
        : null

  useEffect(() => {
    if (authLoading) return
    if (!user || !accessToken) {
      const query = params.toString()
      router.replace(loginUrlFor(`/app/integrations/github/callback${query ? `?${query}` : ''}`))
      return
    }
    if (earlyMessage || startedRef.current) return
    startedRef.current = true

    apiPost<CompleteResponse>(
      '/api/v1/integrations/github/installations/complete',
      { installationId, state, code: code ?? undefined, setupAction: setupAction ?? undefined },
      accessToken,
    )
      .then((result) => {
        setPageState({ status: 'success', projectId: result.projectId, accountLogin: result.accountLogin })
        setTimeout(() => router.push(`/app/projects/${result.projectId}/integrations/github`), 1500)
      })
      .catch((err: ApiError) => {
        setPageState({ status: 'error', message: githubCallbackMessage(err.code) })
      })
  }, [authLoading, user, accessToken, params, router, installationId, state, code, setupAction, earlyMessage])

  const view: PageState = earlyMessage ? { status: 'error', message: earlyMessage } : pageState

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="max-w-md w-full text-center">
        {view.status === 'loading' && (
          <div className="flex flex-col items-center gap-3">
            <Skeleton className="h-12 w-12 rounded-lg" />
            <Skeleton className="h-4 w-48" />
            <p className="sr-only">Connecting GitHub…</p>
          </div>
        )}

        {view.status === 'success' && (
          <div>
            <div className="flex items-center justify-center w-16 h-16 rounded-lg bg-muted mx-auto mb-6">
              <CheckCircle2 className="w-8 h-8 text-muted-foreground" />
            </div>
            <h1 className="text-2xl font-bold text-foreground">GitHub connected</h1>
            <p className="mt-2 text-muted-foreground">
              {view.accountLogin ? `${view.accountLogin} is now connected. ` : ''}
              Taking you back to the integration…
            </p>
            <Button
              className="mt-6"
              onClick={() => router.push(`/app/projects/${view.projectId}/integrations/github`)}
            >
              Go to GitHub integration
            </Button>
          </div>
        )}

        {view.status === 'error' && (
          <div>
            <h1 className="text-2xl font-bold text-foreground">Could not connect GitHub</h1>
            <Alert variant="destructive" className="mt-4 text-left">
              <span>{view.message}</span>
            </Alert>
            <Button className="mt-6" onClick={() => router.push('/app')}>
              Go to app
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

export default function GithubCallbackPage() {
  return (
    <Suspense fallback={null}>
      <GithubCallback />
    </Suspense>
  )
}

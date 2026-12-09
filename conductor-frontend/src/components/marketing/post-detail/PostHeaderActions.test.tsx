import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PostHeaderActions } from './PostHeaderActions'
import type { PublishReadinessState } from '@/components/marketing/publishReadiness'

// A readiness state whose action renders nothing: the preflight failed to load.
const erroredReadiness = { preflight: null, error: 'Could not check', moving: false } as unknown as PublishReadinessState
const noPreflight = { preflight: null, error: null, moving: false } as unknown as PublishReadinessState

function renderBar(readiness: PublishReadinessState, sandboxTikTok: boolean) {
  render(
    <PostHeaderActions
      readiness={readiness}
      reviewerActs={false}
      reviewSubmitting={false}
      gateReady
      onApprove={() => {}}
      onRequestChanges={() => {}}
      menu={null}
      sandboxTikTok={sandboxTikTok}
    />
  )
}

describe('PostHeaderActions sandbox notice', () => {
  it('says only the sandbox target users can see the post, even when the readiness action renders nothing', () => {
    renderBar(noPreflight, true)
    expect(screen.getByTestId('sandbox-notice')).toHaveTextContent(/only the sandbox.s target users can see them/)
  })

  it('still shows the notice when the preflight errored', () => {
    renderBar(erroredReadiness, true)
    expect(screen.getByTestId('sandbox-notice')).toBeInTheDocument()
  })

  it('shows no notice for Production', () => {
    renderBar(noPreflight, false)
    expect(screen.queryByTestId('sandbox-notice')).not.toBeInTheDocument()
  })
})

'use client'

// The per-target publish options a Pinterest destination carries, beyond the Post's title and caption
// (which travel as the Pin's title and description).
//
// Pinterest is feed-only and image-only for now, so nothing here branches on format. Every field but the
// board is optional and omitted rather than defaulted when nobody has touched it, the same rule the other
// platforms' bags follow. The board is the one required choice: a Pin cannot be created without it, and the
// approval gate checks it against the boards cached on the connection.

import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { apiErrorMessage } from '@/lib/api'
import type { PublishTargetBoard } from './destinations/types'

export interface PinterestPublishOptionValues {
  /** The board the Pin is saved to. Required to publish. */
  boardId?: string
  /** Where the Pin sends people: an absolute http(s) URL, up to 2048 characters. */
  link?: string
  /** Up to 500 characters; applied to single-image Pins. */
  altText?: string
  /** Sends Pinterest's AI_MODIFIED disclosure. */
  aiModified?: boolean
}

export const PINTEREST_LINK_MAX = 2048
export const PINTEREST_ALT_TEXT_MAX = 500

/** Fills a stored (or absent) payload out without inventing values for fields nobody set. */
export function normalizePinterestOptions(
  raw: Partial<PinterestPublishOptionValues> | null | undefined
): PinterestPublishOptionValues {
  return { ...raw }
}

/** Why a link can't be used, or null when it is empty or fine. Mirrors the approval gate's own rule. */
export function pinterestLinkProblem(link: string | undefined): string | null {
  const text = (link ?? '').trim()
  if (text === '') return null
  if (text.length > PINTEREST_LINK_MAX) return `The link must be ${PINTEREST_LINK_MAX} characters or fewer.`
  try {
    const url = new URL(text)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) return null
  } catch {
    // falls through to the message below
  }
  return 'Enter a full link starting with http:// or https://.'
}

interface PinterestPublishOptionsProps {
  idPrefix: string
  /** The account's cached boards: `null` = never loaded, `[]` = the account has none. */
  boards: PublishTargetBoard[] | null | undefined
  /** Re-reads the boards from Pinterest. Rejects with the reason when it can't. */
  onRefreshBoards: () => Promise<void>
  /** The Post's own tracked link, suggested (never applied automatically) when the link is empty. */
  trackedLink?: string | null
  /** This destination carries more than one image: alt text applies to single-image Pins only. */
  isCarousel?: boolean
  value: PinterestPublishOptionValues
  onChange: (next: PinterestPublishOptionValues) => void
  disabled?: boolean
}

export function PinterestPublishOptions({
  idPrefix,
  boards,
  onRefreshBoards,
  trackedLink,
  isCarousel,
  value,
  onChange,
  disabled,
}: PinterestPublishOptionsProps) {
  const set = (patch: Partial<PinterestPublishOptionValues>) => onChange({ ...value, ...patch })
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  async function refresh() {
    setRefreshing(true)
    setRefreshError(null)
    try {
      await onRefreshBoards()
    } catch (err) {
      setRefreshError(apiErrorMessage(err, 'Could not refresh the boards from Pinterest.'))
    } finally {
      setRefreshing(false)
    }
  }

  const list = boards ?? []
  const known = value.boardId ? list.some((b) => b.id === value.boardId) : true
  const linkProblem = pinterestLinkProblem(value.link)
  const altLength = (value.altText ?? '').length
  const usingTrackedLink = Boolean(trackedLink) && value.link === trackedLink
  // Offered, never applied on its own: a write here would send an approved Post back for review.
  const suggestTracked = Boolean(trackedLink) && !value.link

  return (
    <div className="space-y-4 border-t border-border bg-surface-raised px-4 py-3">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${idPrefix}-board`}>Board</Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || refreshing}
            onClick={() => void refresh()}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
            {refreshing ? 'Refreshing…' : 'Refresh boards'}
          </Button>
        </div>
        {boards == null ? (
          <p className="text-sm text-muted-foreground">
            Boards haven&apos;t been loaded yet. Refresh to load this account&apos;s boards.
          </p>
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This account has no boards. Create one on Pinterest, then refresh.
          </p>
        ) : (
          <Select
            id={`${idPrefix}-board`}
            disabled={disabled}
            value={value.boardId ?? ''}
            onChange={(e) => set({ boardId: e.target.value || undefined })}
          >
            <option value="">Choose a board</option>
            {!known && value.boardId && <option value={value.boardId}>Unknown board ({value.boardId})</option>}
            {list.map((board) => (
              <option key={board.id} value={board.id}>
                {board.name}
                {board.privacy === 'SECRET' || board.privacy === 'PROTECTED' ? ' (secret)' : ''}
              </option>
            ))}
          </Select>
        )}
        {!known && boards != null && list.length > 0 && (
          <p className="text-xs text-destructive">
            This board isn&apos;t on the account any more. Choose another, or refresh if it was just created.
          </p>
        )}
        {refreshError && (
          <p role="alert" className="text-xs text-destructive">
            {refreshError}
          </p>
        )}
        <p className="text-xs text-muted-foreground">Each Pin is saved to one board. Required to publish.</p>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-link`}>Link</Label>
        <Input
          id={`${idPrefix}-link`}
          type="url"
          inputMode="url"
          placeholder="https://"
          disabled={disabled}
          value={value.link ?? ''}
          aria-invalid={linkProblem ? true : undefined}
          onChange={(e) => set({ link: e.target.value === '' ? undefined : e.target.value })}
        />
        {suggestTracked && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 break-all">
              Your Post&apos;s tracked App Store link, so installs from this Pin are attributed: {trackedLink}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => set({ link: trackedLink ?? undefined })}
            >
              Use tracked link
            </Button>
          </div>
        )}
        {linkProblem ? (
          <p className="text-xs text-destructive">{linkProblem}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {usingTrackedLink
              ? 'This is your Post’s tracked App Store link, so installs from this Pin are attributed. You can change it.'
              : 'Where the Pin sends people. Without one, the Pin goes nowhere when clicked.'}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-alt-text`}>Alt text</Label>
        <textarea
          id={`${idPrefix}-alt-text`}
          rows={2}
          maxLength={PINTEREST_ALT_TEXT_MAX}
          placeholder="Describe the image for screen readers"
          disabled={disabled}
          value={value.altText ?? ''}
          onChange={(e) => set({ altText: e.target.value === '' ? undefined : e.target.value })}
          className="flex w-full rounded-md border border-border-strong bg-background px-3 py-2 text-sm max-md:text-base text-foreground placeholder:text-foreground-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
        />
        <div className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
          <span>{isCarousel ? 'Applies to single-image Pins; a carousel Pin ignores it.' : 'Up to 500 characters.'}</span>
          <span aria-label="Alt text length">
            {altLength}/{PINTEREST_ALT_TEXT_MAX}
          </span>
        </div>
      </div>

      <div className="flex items-start justify-between gap-3">
        <span id={`${idPrefix}-ai-modified-label`} className="block text-sm text-foreground">
          Label this Pin as AI-modified
        </span>
        <Switch
          id={`${idPrefix}-ai-modified`}
          checked={value.aiModified ?? false}
          disabled={disabled}
          onCheckedChange={(checked) => set({ aiModified: checked ? true : undefined })}
          aria-labelledby={`${idPrefix}-ai-modified-label`}
        />
      </div>

      <p className="text-xs text-muted-foreground">
        Pinterest favours tall images; 2:3 (for example 1000 × 1500) works best. The Post&apos;s title becomes the Pin
        title and its caption the description.
      </p>
    </div>
  )
}

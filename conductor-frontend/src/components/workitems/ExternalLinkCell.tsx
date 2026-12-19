'use client'

// Where a Work Item ended up outside Conductor, on a list or calendar surface.
//
// It exists because of a gap that made the publishing pipeline quietly annoying: a Post's permalink was
// recorded, rendered once on the Post detail page, and nowhere else. The calendar — MARKETING's own
// default view — and the list both showed a "Published" badge with no way to reach the thing that was
// published. A human looking at a month of green chips had to open each one to answer "where is it?".
//
// It shows only links to a live social post (`instagram_post`, `tiktok_post`, ...: an Asset type that starts
// with a publish platform). Those sit beside the Post's platform icons, so a reader knows what they open.
// Every other link — an Issue's `github_pr`, say — stays on the item's detail page: on a list row a run of
// identical arrows says nothing about where each one goes (13 linked PRs drew 13 arrows on one PRD row).
// The rule reads the link's own type, not the Workflow, so it holds before the Workflow view has loaded.

import { ExternalLink } from 'lucide-react'
import type { PublishPlatform } from '@/components/marketing/destinations/types'
import type { WorkItemExternalLink } from '@/components/workitems/listTypes'

const POST_PLATFORMS: readonly PublishPlatform[] = ['facebook', 'instagram', 'youtube', 'tiktok', 'pinterest']

/** Whether a link is a live social post: its Asset type starts with `<platform>_`. */
export function isPostLink(link: WorkItemExternalLink): boolean {
  const type = link.type.trim().toLowerCase()
  return POST_PLATFORMS.some((p) => type.startsWith(`${p}_`))
}

/** The host, for a tooltip — `instagram.com` reads as a place; the full URL reads as noise. */
function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

function describe(link: WorkItemExternalLink): string {
  return link.label ? `${link.label} — ${hostOf(link.url)}` : hostOf(link.url)
}

/**
 * One icon when there is one link, one per link when there are a few. No collapsing into a count: two
 * accounts is the common case for a Post, and "2 links" would put the trip back that this removes.
 */
export function ExternalLinkCell({ links }: { links?: WorkItemExternalLink[] }) {
  const posts = (links ?? []).filter(isPostLink)
  if (posts.length === 0) return null

  return (
    <span className="flex items-center gap-1">
      {posts.map((link) => (
        <a
          key={link.url}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          title={describe(link)}
          aria-label={`Open ${describe(link)}`}
          // stopPropagation, not preventDefault: on the calendar this sits inside a chip that is itself
          // a link to the Work Item, and without it a click would navigate to both.
          onClick={(e) => e.stopPropagation()}
          className="text-muted-foreground transition-colors hover:text-primary"
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      ))}
    </span>
  )
}

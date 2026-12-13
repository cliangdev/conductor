import type { VersionSummary } from '@/lib/document-versions-api'

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** "Dec 12, 12:23 PM" */
export const stampOf = (iso: string) =>
  new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** The date header a version sits under: TODAY, YESTERDAY, then "DEC 11" (with the year when it is not this one). */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const day = new Date(iso)
  if (sameDay(day, now)) return 'TODAY'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(day, yesterday)) return 'YESTERDAY'
  const withYear = day.getFullYear() !== now.getFullYear()
  return day
    .toLocaleDateString([], { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) })
    .toUpperCase()
}

// Static class names so Tailwind sees them; the status ramp doubles as the categorical palette.
const DOTS = ['bg-status-review', 'bg-status-approved', 'bg-status-progress', 'bg-status-code-review', 'bg-status-done']

/** A stable dot colour per author: the same person or agent always gets the same one. */
export function authorDot(author: VersionSummary['author']): string {
  const key = author.userId ?? `label:${author.label}`
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return DOTS[hash % DOTS.length]!
}

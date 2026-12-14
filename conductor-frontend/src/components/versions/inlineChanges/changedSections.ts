import type { VersionContent } from '@/lib/document-versions-api'
import { diffHtml, CHANGE_ATTR } from './htmlDiff'
import { markdownToHtml } from './InlineChanges'

const HEADING = /^h[1-4]$/

/** A heading's text as the new version has it: struck (removed) words only count when nothing else is left. */
function headingText(el: Element): string {
  const clone = el.cloneNode(true) as Element
  clone.querySelectorAll('del').forEach((d) => d.remove())
  const kept = clone.textContent?.replace(/\s+/g, ' ').trim()
  return kept || (el.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * The headings (h1 to h4) of the sections that changed between two versions, unique, in document order. A change
 * belongs to the nearest heading before it in the merged diff, which is the new version's heading, or the old one's
 * for a removed block. Changes before any heading, or a diff too large to compute, name nothing.
 */
export function changedSections(
  previous: VersionContent | null, current: VersionContent, kind: 'markdown' | 'html',
): string[] {
  if (!previous) return []
  const prep = (c: string) => (kind === 'markdown' ? markdownToHtml(c) : c)
  const result = diffHtml(prep(previous.content), prep(current.content))
  if ('skipped' in result || result.changes === 0) return []
  const doc = new DOMParser().parseFromString(result.html, 'text/html')
  const found: string[] = []
  let heading: string | null = null
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
    if (HEADING.test(node.tagName.toLowerCase())) heading = headingText(node)
    // A removed heading is re-emitted struck; it stays the section the change belongs to.
    if (heading && node.hasAttribute(CHANGE_ATTR) && !found.includes(heading)) found.push(heading)
  }
  return found
}

const MAX_HEADING_LENGTH = 40

/** "edited Pricing" for one section, "3 sections" for more; undefined when no section is known. */
export function sectionsText(sections: readonly string[]): string | undefined {
  if (sections.length === 0) return undefined
  if (sections.length > 1) return `${sections.length} sections`
  const h = sections[0]!
  return `edited ${h.length > MAX_HEADING_LENGTH ? `${h.slice(0, MAX_HEADING_LENGTH - 1).trimEnd()}…` : h}`
}

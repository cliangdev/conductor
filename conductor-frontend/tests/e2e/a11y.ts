import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

export interface KnownViolation {
  /** axe rule id, e.g. `color-contrast`. */
  rule: string
  /** The exact axe target selectors tolerated, as printed in a failure. Any other node of this rule fails. */
  targets: string[]
  /** Why it is tolerated, and what would fix it. */
  reason: string
}

export interface A11yOptions {
  /** CSS selector to limit the scan to (e.g. an open dialog). */
  include?: string
  /** CSS selectors to leave out. */
  exclude?: string[]
  /** Page name to look up in KNOWN_VIOLATIONS (see tests/e2e/pages.ts). */
  route?: string
  /** Overrides KNOWN_VIOLATIONS[route]; used by the helper's own self-check. */
  known?: KnownViolation[]
}

/**
 * Pre-existing violations we have not fixed yet, keyed by page name, each with its exact element selectors
 * and a reason. Matching is per element: a new element that breaks an allowlisted rule still fails, and an
 * entry whose element no longer violates fails too ("stale"), so the list only ever shrinks.
 * RULE: never add an entry to make a NEW violation pass. Fix the UI instead.
 */
export const KNOWN_VIOLATIONS: Record<string, KnownViolation[]> = {
  'issues-list': [
    { rule: 'color-contrast', targets: [
      "#wi-row-wi-1 > .ml-auto.gap-3.flex > .w-14.text-right.text-foreground-subtle",
      "#wi-row-wi-2 > .ml-auto.gap-3.flex > .w-14.text-right.text-foreground-subtle",
      "#wi-row-wi-3 > .ml-auto.gap-3.flex > .w-14.text-right.text-foreground-subtle",
    ], reason: 'Row meta text (text-foreground-subtle, the age column) is below 4.5:1 on the list background. Needs a design-token decision.' },
    { rule: 'target-size', targets: [
      "#radix-_r_k_",
      "#radix-_r_m_",
    ], reason: 'Two small icon buttons in the list toolbar are under 24px with no spacing. Needs a toolbar sizing pass. (Radix ids come from React useId and shift if the tree above them changes; re-pin them then, never add new ones.)' },
  ],
  'work-item-detail': [
    { rule: 'color-contrast', targets: [
      ".flex-wrap.gap-3.items-center > .py-0\\.5.bg-status-review\\/10.text-status-review",
      ".last\\:border-b-0.px-4.border-b:nth-child(1) > .py-0\\.5.bg-status-review\\/10.text-status-review",
    ], reason: 'text-status-review on bg-status-review/10 badge fails 4.5:1 in light mode. Needs a status-ramp token change.' },
    { rule: 'aria-prohibited-attr', targets: [
      ".animate-pulse",
    ], reason: 'A skeleton (.animate-pulse) element carries an aria-label on a role-less div.' },
    { rule: 'label-content-name-mismatch', targets: [
      "#wi-tab-activity",
    ], reason: 'The Activity tab (#wi-tab-activity) has an aria-label that does not contain its visible text.' },
  ],
  'work-item-detail-dark': [
    { rule: 'aria-prohibited-attr', targets: [
      ".animate-pulse",
    ], reason: 'Same skeleton element as work-item-detail.' },
    { rule: 'label-content-name-mismatch', targets: [
      "#wi-tab-activity",
    ], reason: 'Same Activity tab as work-item-detail.' },
  ],
  'workflow-runs': [
    { rule: 'color-contrast', targets: [
      "div:nth-child(1) > .gap-1\\.5.flex > .bg-status-done\\/10.text-status-done.py-0\\.5",
      ".h-\\[38px\\].cursor-pointer:nth-child(1) > td:nth-child(1) > .gap-1\\.5.flex > .bg-status-done\\/10.text-status-done.py-0\\.5",
      ".h-\\[38px\\].cursor-pointer:nth-child(3) > td:nth-child(1) > .gap-1\\.5.flex > .bg-status-done\\/10.text-status-done.py-0\\.5",
      ".bg-status-failed\\/10",
      ".bg-status-review\\/10",
    ], reason: 'text-status-done and text-status-failed on their /10 tinted badge backgrounds fail 4.5:1 in light mode. Status-ramp token change.' },
  ],
  'marketing-insights': [
    { rule: 'color-contrast', targets: [
      ".text-status-done",
    ], reason: 'text-status-done on the page background fails 4.5:1 in light mode. Status-ramp token change.' },
  ],
}

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

const key = (rule: string, target: string) => `${rule} @ ${target}`

export async function expectNoA11yViolations(page: Page, opts: A11yOptions = {}) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS)
  if (opts.include) builder = builder.include(opts.include)
  for (const sel of opts.exclude ?? []) builder = builder.exclude(sel)

  const known = opts.known ?? KNOWN_VIOLATIONS[opts.route ?? ''] ?? []
  const allowed = new Set(known.flatMap((k) => k.targets.map((t) => key(k.rule, t))))
  const { violations } = await builder.analyze()

  const seen = new Set<string>()
  const problems: string[] = []
  for (const v of violations) {
    const fresh = v.nodes.filter((n) => {
      const k = key(v.id, n.target.join(' '))
      seen.add(k)
      return !allowed.has(k)
    })
    if (fresh.length === 0) continue
    const targets = fresh.map((n) => `      ${JSON.stringify(n.target.join(' '))}`).join('\n')
    problems.push(`  ${v.id} (${v.impact ?? 'n/a'}): ${v.help}  [${fresh.length} new node(s)]\n${targets}`)
  }

  const stale = [...allowed].filter((k) => !seen.has(k))
  if (stale.length > 0) {
    problems.push(`  stale KNOWN_VIOLATIONS entries (no longer violating; remove them):\n${stale.map((k) => `      ${k}`).join('\n')}`)
  }

  if (problems.length === 0) return
  throw new Error(`accessibility check failed${opts.route ? ` on ${opts.route}` : ''}:\n${problems.join('\n')}`)
}

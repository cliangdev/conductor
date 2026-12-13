import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

export interface A11yOptions {
  /** CSS selector to limit the scan to (e.g. an open dialog). */
  include?: string
  /** CSS selectors to leave out. */
  exclude?: string[]
  /** Rule ids to ignore for this call only. Prefer KNOWN_VIOLATIONS, which forces a reason. */
  allow?: string[]
}

/**
 * Pre-existing violations we have not fixed yet, keyed by page name (see tests/e2e/pages.ts), with the
 * reason each is tolerated. RULE: an entry needs a reason and a follow-up; never add one to make a NEW
 * violation pass. Fix the UI instead. Remove the entry when the UI is fixed.
 */
export const KNOWN_VIOLATIONS: Record<string, { rule: string; reason: string }[]> = {
  'issues-list': [
    { rule: 'color-contrast', reason: 'Row meta text (text-foreground-subtle, the age column) is below 4.5:1 on the list background. Needs a design-token decision.' },
    { rule: 'target-size', reason: 'Two small icon buttons in the list toolbar are under 24px with no spacing. Needs a toolbar sizing pass.' },
  ],
  'work-item-detail': [
    { rule: 'color-contrast', reason: 'text-status-review on bg-status-review/10 badge fails 4.5:1 in light mode. Needs a status-ramp token change.' },
    { rule: 'aria-prohibited-attr', reason: 'A skeleton (.animate-pulse) element carries an aria-label on a role-less div.' },
    { rule: 'label-content-name-mismatch', reason: 'The Activity tab (#wi-tab-activity) has an aria-label that does not contain its visible text.' },
  ],
  'work-item-detail-dark': [
    { rule: 'aria-prohibited-attr', reason: 'Same skeleton element as work-item-detail.' },
    { rule: 'label-content-name-mismatch', reason: 'Same Activity tab as work-item-detail.' },
  ],
  'workflow-runs': [
    { rule: 'color-contrast', reason: 'text-status-done and text-status-failed on their /10 tinted badge backgrounds fail 4.5:1 in light mode. Status-ramp token change.' },
  ],
  'marketing-insights': [
    { rule: 'color-contrast', reason: 'text-status-done on the page background fails 4.5:1 in light mode. Status-ramp token change.' },
  ],
}

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

export async function expectNoA11yViolations(page: Page, opts: A11yOptions & { route?: string } = {}) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS)
  if (opts.include) builder = builder.include(opts.include)
  for (const sel of opts.exclude ?? []) builder = builder.exclude(sel)

  const allowed = new Set([...(KNOWN_VIOLATIONS[opts.route ?? ''] ?? []).map((k) => k.rule), ...(opts.allow ?? [])])
  const { violations } = await builder.analyze()
  const found = violations.filter((v) => !allowed.has(v.id))
  if (found.length === 0) return

  const lines = found.map((v) => {
    const targets = v.nodes.slice(0, 3).map((n) => `      ${n.target.join(' ')}`).join('\n')
    return `  ${v.id} (${v.impact ?? 'n/a'}): ${v.help}  [${v.nodes.length} node(s)]\n${targets}`
  })
  throw new Error(`${found.length} accessibility violation(s)${opts.route ? ` on ${opts.route}` : ''}:\n${lines.join('\n')}`)
}

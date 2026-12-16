import { expect, type Page } from '@playwright/test'

/** The page's clock when a draft test runs, and the moment the seeded draft was last changed (a minute earlier). */
const NOW = Date.parse('2026-12-14T10:30:00Z')
export const DRAFT_TEXT = '# Changed\n\nTyped before the tab closed.'

/**
 * Seeds a browser draft of prd.md (doc-prd, hash h1 in the mock API) for the signed-in mock user, with the clock fixed
 * so the offered time is stable. `stale` names a base hash the document no longer has.
 * Call before navigating.
 */
export async function seedDraft(page: Page, opts: { stale?: boolean } = {}) {
  // Only the wall clock moves (timers keep running), so the page loads as usual.
  await page.addInitScript((now) => {
    const RealDate = Date
    const offset = now - RealDate.now()
    class FixedDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(RealDate.now() + offset)
        else super(...(args as [number]))
      }
      static now() { return RealDate.now() + offset }
    }
    window.Date = FixedDate as DateConstructor
  }, NOW)
  const draft = { version: 1, text: DRAFT_TEXT, baseHash: opts.stale ? 'h0' : 'h1', savedAt: NOW - 60_000 }
  await page.addInitScript((d) => {
    window.localStorage.setItem('doc_draft_user-1_doc-prd', JSON.stringify(d))
  }, draft)
}

export const draftOffer = (page: Page) => page.getByRole('status').filter({ hasText: 'Restore unsaved changes' })

/** Clicks Edit and waits for the editor and the offer. */
export async function openEditorWithOffer(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeVisible()
  await expect(draftOffer(page)).toBeVisible()
}

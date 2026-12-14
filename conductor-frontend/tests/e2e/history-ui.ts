import { expect, type Locator, type Page } from '@playwright/test'

/** History mode's version list: one row per version, found by its number (rows are not buttons-in-buttons). */
export const versionRow = (panel: Locator, n: number): Locator => panel.locator(`[data-version="${n}"]`)

/** Click a row to view that version. */
export async function viewVersion(panel: Locator, n: number) {
  await versionRow(panel, n).click()
}

/** Open a row's ⋮ menu and pick an item (Restore this version, Compare with current, Name version, Copy link, ...). */
export async function pickRowAction(panel: Locator, page: Page, n: number, item: string | RegExp) {
  await versionRow(panel, n).hover()
  await panel.getByRole('button', { name: `More actions for version ${n}` }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

/** ← back: from a compare it returns to the version, from a version it leaves history. */
export async function goBack(page: Page, from: 'compare' | 'history') {
  await page.getByRole('button', { name: from === 'compare' ? 'Back to version' : 'Exit history' }).click()
}

/** The version on screen reads "v<n> · ..." on the change bar's second line. */
export async function expectViewing(page: Page, n: number) {
  await expect(page.getByText(new RegExp(`^v${n} · `))).toBeVisible()
}

/** The View ▾ menu next to the page: pick Rendered or Source, or flip Highlight changes. */
export async function chooseView(page: Page, item: 'Rendered' | 'Source') {
  await page.getByRole('button', { name: 'View', exact: true }).click()
  await page.getByRole('menuitemradio', { name: item, exact: true }).click()
}

export async function toggleHighlight(page: Page) {
  await page.getByRole('button', { name: 'View', exact: true }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Highlight changes' }).click()
}

/** Compare two: the rail's button, then the older version, then the newer. */
export async function compareTwo(panel: Locator, older: number, newer: number) {
  await panel.getByRole('button', { name: 'Compare two' }).click()
  await versionRow(panel, older).click()
  await versionRow(panel, newer).click()
}

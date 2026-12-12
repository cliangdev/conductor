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

/** The version on screen reads "v<n> · ..." in the header. */
export async function expectViewing(page: Page, n: number) {
  await expect(page.getByRole('heading', { level: 2, name: new RegExp(`^v${n}\\b`) })).toBeVisible()
}

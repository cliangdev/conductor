import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-135: the per-tab menu is named per tab, opens from the keyboard, returns focus on Escape; the open dialog is clean.
test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-11'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
})

test('each trigger is named for its tab', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Actions for prd.md' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Actions for notes.md' })).toBeVisible()
})

for (const key of ['Enter', 'Space']) {
  test(`${key} opens the menu, arrows move, Escape closes and focus returns to the trigger`, async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Actions for prd.md' })
    await trigger.focus()
    await page.keyboard.press(key)
    const item = page.getByRole('menuitem', { name: /Rename/ })
    await expect(item).toBeVisible()
    await expect(item).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: /Delete/ })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(item).toBeHidden()
    await expect(trigger).toBeFocused()
  })
}

test('no axe violations with the rename dialog open', async ({ page }) => {
  await page.getByRole('button', { name: 'Actions for prd.md' }).click()
  await page.getByRole('menuitem', { name: /Rename/ }).click()
  await expect(page.getByLabel('Filename')).toBeVisible()
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

// COND-190: prd.md is a name commands look for, so the dialog shows the warning, and the scan covers it.
test('no axe violations while the commands warning shows, and the field is described by it', async ({ page }) => {
  await page.getByRole('button', { name: 'Actions for prd.md' }).click()
  await page.getByRole('menuitem', { name: /Rename/ }).click()
  await expect(page.getByTestId('command-name-warning')).toBeVisible()
  await expect(page.getByLabel('Filename')).toHaveAccessibleDescription(/Conductor commands/)
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

// TP-179: a dialog opened from the tab menu takes the focus, keeps it, and gives it back to the trigger on close.
// Asserting only that the dialog is visible let focus stay behind it, so these read document.activeElement itself.
const activeInDialog = (page: import('@playwright/test').Page) =>
  page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))

async function expectFocusStaysInDialog(page: import('@playwright/test').Page) {
  // Polled: Tab out of the last control passes through a focus guard for a moment before it wraps.
  for (let i = 0; i < 5; i++) {
    await expect.poll(() => activeInDialog(page), { message: `after ${i} Tab presses` }).toBe(true)
    await page.keyboard.press('Tab')
  }
}

for (const how of ['keyboard', 'mouse'] as const) {
  test(`Rename from the tab menu by ${how}: the Filename field has focus, Tab stays inside, closing returns to the trigger`, async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Actions for notes.md' })
    if (how === 'keyboard') {
      await trigger.focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
    } else {
      await trigger.click()
      await page.getByRole('menuitem', { name: /Rename/ }).click()
    }
    const field = page.getByLabel('Filename')
    await expect(field).toBeVisible()
    await expect(field).toBeFocused()
    await expectFocusStaysInDialog(page)
    await page.keyboard.press('Escape')
    await expect(field).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test(`Delete from the tab menu by ${how}: Cancel has focus, Tab stays inside, closing returns to the trigger`, async ({ page }) => {
    const trigger = page.getByRole('button', { name: 'Actions for notes.md' })
    if (how === 'keyboard') {
      await trigger.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menuitem', { name: /Rename/ })).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(page.getByRole('menuitem', { name: /Delete/ })).toBeFocused()
      await page.keyboard.press('Enter')
    } else {
      await trigger.click()
      await page.getByRole('menuitem', { name: /Delete/ }).click()
    }
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expectFocusStaysInDialog(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(trigger).toBeFocused()
  })
}

import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { editorBox, openPrompt } from '../doc-conflict'

// The conflict, deleted-document and unsaved-changes prompts: axe scan, focus moved in and trapped, Escape keeps
// the edits, focus goes back, and the destructive choice is not the one focused first.

test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-1'
const TITLES = {
  conflict: 'This doc changed since you opened it',
  deleted: 'This document was deleted',
  unsaved: 'Discard unsaved changes?',
} as const
/** The button that does the destructive thing, per prompt. */
const DESTRUCTIVE = { conflict: 'Replace with mine', deleted: 'Discard', unsaved: 'Discard' } as const
/** What opened each prompt, so focus can be checked on its way back. */
const OPENER = { conflict: 'Save', deleted: 'Save', unsaved: 'Activity' } as const

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
})

for (const kind of ['conflict', 'deleted', 'unsaved'] as const) {
  test.describe(kind, () => {
    test('no axe violations inside the dialog', async ({ page }) => {
      await openPrompt(page, kind)
      await expectNoA11yViolations(page, { include: '[role="dialog"]' })
    })

    test('focus moves into the dialog, is trapped, and does not start on the destructive choice', async ({ page }) => {
      await openPrompt(page, kind)
      const dialog = page.getByRole('dialog')
      await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)
      expect(await page.evaluate(() => document.activeElement?.textContent)).not.toBe(DESTRUCTIVE[kind])
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab')
        // The dialog's focus guards hand focus back a moment after Tab lands on them.
        await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true)
      }
    })

    test('Escape closes it, keeps the edits, and focus returns to what opened it', async ({ page }) => {
      await openPrompt(page, kind)
      await page.keyboard.press('Escape')
      await expect(page.getByText(TITLES[kind])).toBeHidden()
      await expect(editorBox(page)).toHaveValue('# Changed\n\nMy edit.')
      const opener = kind === 'unsaved' ? page.getByRole('tab', { name: OPENER[kind] }) : page.getByRole('button', { name: OPENER[kind], exact: true })
      await expect(opener).toBeFocused()
    })
  })
}

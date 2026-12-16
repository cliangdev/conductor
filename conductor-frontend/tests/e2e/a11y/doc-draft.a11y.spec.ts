import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { editorBox } from '../doc-conflict'
import { DRAFT_TEXT, draftOffer, openEditorWithOffer, seedDraft } from '../doc-draft'

// The restore offer: announced as a status, Restore and Discard reached by keyboard, no axe violations.

test.use({ viewport: { width: 1280, height: 800 }, locale: 'en-US', timezoneId: 'UTC' })

const URL = '/app/projects/proj-1/engineering/issues/COND-1'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await seedDraft(page, { stale: true })
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  await openEditorWithOffer(page)
})

test('the offer is a status and has no axe violations', async ({ page }) => {
  await expect(draftOffer(page)).toHaveAttribute('role', 'status')
  await expect(draftOffer(page)).toContainText('The document changed since this draft; saving will ask you to choose.')
  await expectNoA11yViolations(page, { include: '[aria-label="Editing prd.md"]' })
})

test('Restore and Discard are reachable by keyboard', async ({ page }) => {
  const offer = draftOffer(page)
  const restore = offer.getByRole('button', { name: 'Restore' })
  await restore.focus()
  await page.keyboard.press('Tab')
  await expect(offer.getByRole('button', { name: 'Discard' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(restore).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(offer).toBeHidden()
  await expect(editorBox(page)).toHaveValue(DRAFT_TEXT)
})

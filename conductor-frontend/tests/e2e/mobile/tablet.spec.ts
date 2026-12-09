import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from './mock-api'

// Runs in the `tablet` project only (820x1180): the Work Item document keeps a readable measure.
const MIN_DOC_WIDTH = 560

test('Work Item detail document is at least 560px wide at 820px', async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-1')
  const heading = page.locator('main').getByText('Goals').filter({ visible: true }).first()
  await expect(heading).toBeVisible()
  const width = await heading.evaluate((el) => (el.parentElement as HTMLElement).getBoundingClientRect().width)
  expect(page.viewportSize()!.width).toBe(820)
  expect(width).toBeGreaterThanOrEqual(MIN_DOC_WIDTH)
})

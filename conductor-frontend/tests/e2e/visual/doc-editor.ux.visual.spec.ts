import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { holdSaves, openDocEditor } from '../editor'

// Behaviour of the Work Item editor in a real browser (no screenshots): one PUT per save, and no layout jump.

const URL = '/app/projects/proj-1/engineering/issues/COND-1'

test.use({ viewport: { width: 1280, height: 800 } })

test('Save is disabled while its PUT is in flight: two fast clicks send one PUT', async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  const saves = await holdSaves(page)
  await openRoute(page, URL)
  await openDocEditor(page)
  await page.getByRole('region', { name: 'Editing prd.md' }).getByRole('textbox').fill('# Changed')
  await page.getByRole('button', { name: 'Save' }).dblclick()
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  expect(saves.puts()).toBe(1)
  saves.release()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  expect(saves.puts()).toBe(1)
})

test('entering and leaving edit mode does not move the header or the tab strip', async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  const header = page.getByRole('heading', { level: 1 }).first()
  const tabs = page.getByRole('tablist', { name: 'Work item content' })
  await expect(tabs).toBeVisible()
  const before = { header: await header.boundingBox(), tabs: await tabs.boundingBox() }

  await openDocEditor(page)
  expect({ header: await header.boundingBox(), tabs: await tabs.boundingBox() }).toEqual(before)

  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  expect({ header: await header.boundingBox(), tabs: await tabs.boundingBox() }).toEqual(before)
})

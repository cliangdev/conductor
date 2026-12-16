import { expect, test, type Route } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-187: the whole in-app flow in a real browser and the real Next router. The editor must open after the
// client-side navigation from the list (the address bar only changes once the new route commits), and the
// `edit` flag must be gone from the URL afterwards. No screenshots: this is a behaviour check.

test.use({ viewport: { width: 1280, height: 800 } })

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const fulfill = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) })

test('creating an issue with first document prd.md opens it in the editor and drops ?edit=1', async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  const puts: string[] = []
  await page.route(/\/api\/v2\/projects\/proj-1\/work-items$/, (route) =>
    route.request().method() === 'POST' ? fulfill(route, 201, { id: 'wi-1', displayId: 'COND-1' }) : route.fallback())
  await page.route(/\/work-items\/wi-1\/documents\/prd\.md$/, (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    puts.push(route.request().url())
    return fulfill(route, 200, { id: 'doc-prd', filename: 'prd.md', contentHash: 'h1' })
  })

  await openRoute(page, '/app/projects/proj-1/engineering/issues')
  await page.getByRole('button', { name: /^New / }).click()
  await page.getByLabel(/^Title/).fill('Checkout redesign')
  await page.getByLabel(/^First document/).fill('prd.md')
  await page.getByRole('button', { name: /^Create / }).click()

  await expect(page).toHaveURL(/\/issues\/COND-1/)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.has('edit')).toBe(false)
  expect(new URL(page.url()).searchParams.get('doc')).toBe('prd.md')
  expect(puts).toHaveLength(1)
})

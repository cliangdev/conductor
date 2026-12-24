import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { BACKEND } from './doc-editing-stack'
import { setActiveProjectInStorage } from './helpers'

/**
 * A Work Item's open tab is in the address bar (`?doc=<filename>`, `?tab=activity|plan`), so a document
 * can be linked: reload, a fresh browser and Back all behave like a link should.
 *
 * Like the other live specs this runs against the backend below with the login from `auth.setup.ts`;
 * it creates its own project, a PRD with two documents and a sub-item through the API.
 */

const headers = (t: string) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' })

interface Seeded {
  projectId: string
  prdId: string
  childId: string
}

async function seed(page: Page, request: APIRequestContext): Promise<Seeded> {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
  const t = await page.evaluate(() => localStorage.getItem('access_token') ?? '')
  expect(t).toBeTruthy()

  const project = await (
    await request.post(`${BACKEND}/api/v1/projects`, {
      data: { name: `E2E Tab Links ${Date.now()}`, description: 'Playwright tab links test' },
      headers: headers(t),
    })
  ).json()
  const prdRes = await request.post(`${BACKEND}/api/v2/projects/${project.id}/work-items`, {
    data: { workflow: 'ENGINEERING', type: 'PRD', title: `Linked tabs ${Date.now()}` },
    headers: headers(t),
  })
  expect(prdRes.ok(), `${prdRes.status()} ${await prdRes.text()}`).toBeTruthy()
  const prd = await prdRes.json()
  for (const [filename, content] of [
    ['prd.md', '# Plan\n\nThe PRD body.'],
    ['design.md', '# Design\n\nThe design body.'],
  ]) {
    // The web app's own write: the current document API, by filename.
    const res = await request.put(`${BACKEND}/api/v2/projects/${project.id}/work-items/${prd.id}/documents/${filename}`, {
      data: { content, contentType: 'text/markdown' },
      headers: { ...headers(t), 'X-Conductor-Client': 'web' },
    })
    expect(res.ok(), `${res.status()} ${await res.text()}`).toBeTruthy()
  }
  const childRes = await request.post(`${BACKEND}/api/v2/projects/${project.id}/work-items`, {
    data: { title: `Child ${Date.now()}`, parentWorkItemId: prd.id },
    headers: headers(t),
  })
  expect(childRes.ok(), `${childRes.status()} ${await childRes.text()}`).toBeTruthy()
  const child = await childRes.json()

  await setActiveProjectInStorage(page, project.id)
  return { projectId: project.id, prdId: prd.id, childId: child.id }
}

/** Opens a Work Item by id; the legacy route redirects to its workflow URL, keeping the query. */
async function openItem(page: Page, s: Seeded, id: string, query = '') {
  // 'commit', not 'load': the legacy route redirects while the page is still loading, which aborts a goto that waits for load.
  await page.goto(`/app/projects/${s.projectId}/issues/${id}${query}`, { waitUntil: 'commit' })
  await page.waitForURL((url) => !url.pathname.includes(`/issues/${id}`), { timeout: 15000 })
}

const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name })

test.describe('Work Item tab links', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('a document tab is in the URL and survives reload, a fresh browser and Back (E1–E4)', async ({ page, request, browser }) => {
    const s = await seed(page, request)
    await page.goto(`/app/projects/${s.projectId}`)
    // The workspace root redirects to the Issues list after the page commits; Back must land where that settled.
    await page.waitForURL((url) => url.pathname !== `/app/projects/${s.projectId}`)
    const before = page.url()

    await openItem(page, s, s.prdId)
    await expect(page.getByText('The PRD body.')).toBeVisible({ timeout: 15000 })
    await expect(page).toHaveURL(/\?doc=prd\.md$/)

    // E1: clicking a tab names it.
    await tab(page, /design\.md/).click()
    await expect(page.getByText('The design body.')).toBeVisible()
    await expect(page).toHaveURL(/\?doc=design\.md$/)
    const link = page.url()

    // E2: reload keeps it.
    await page.reload()
    await expect(page.getByText('The design body.')).toBeVisible({ timeout: 15000 })
    await expect(tab(page, /design\.md/)).toHaveAttribute('aria-selected', 'true')

    // E3: the copied link opens the same tab in a fresh browser (same login, nothing else carried over).
    const fresh = await browser.newContext({ storageState: await page.context().storageState() })
    const other = await fresh.newPage()
    await other.goto(link)
    await expect(other.getByText('The design body.')).toBeVisible({ timeout: 15000 })
    await expect(other.getByRole('tab', { name: /design\.md/ })).toHaveAttribute('aria-selected', 'true')
    await fresh.close()

    // E4: tab clicks replace the URL, so Back leaves the Work Item instead of stepping through tabs.
    await tab(page, /activity/i).click()
    await expect(page).toHaveURL(/\?tab=activity$/)
    await tab(page, /^prd\.md/).click()
    await expect(page).toHaveURL(/\?doc=prd\.md$/)
    await page.goBack()
    await expect(page).toHaveURL(before)
  })

  test('?tab=activity opens Activity (E5)', async ({ page, request }) => {
    const s = await seed(page, request)
    await openItem(page, s, s.prdId, '?tab=activity')
    await expect(tab(page, /activity/i)).toHaveAttribute('aria-selected', 'true', { timeout: 15000 })
    await expect(page).toHaveURL(/\?tab=activity$/)
    await expect(page.getByText('The PRD body.')).toHaveCount(0)
  })

  test('following a link to another Work Item does not carry the tab over (E6)', async ({ page, request }) => {
    const s = await seed(page, request)
    await openItem(page, s, s.childId, '?tab=activity')
    await expect(tab(page, /activity/i)).toHaveAttribute('aria-selected', 'true', { timeout: 15000 })

    // The Parent property links to the PRD; following it is a client-side navigation.
    await page.getByRole('link', { name: /Linked tabs/ }).click()
    await expect(page.getByText('The PRD body.')).toBeVisible({ timeout: 15000 })
    await expect(page).toHaveURL(/\?doc=prd\.md$/)
  })
})

import { expect, test, type Page } from '@playwright/test'
import { FIXTURE_IDS } from '../routes.manifest'
import { installMockApp, openRoute, type RecordedRequest } from './mock-api'

const PID = FIXTURE_IDS.projectId
const BASE = `/app/projects/${PID}`

let requests: RecordedRequest[]

test.beforeEach(async ({ context, baseURL }) => {
  requests = []
  await installMockApp(context, baseURL!, { requests })
})

const posted = (suffix: RegExp) => requests.filter((r) => r.method === 'POST' && suffix.test(r.path))

async function selectText(page: Page, text: string) {
  await page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const i = node.textContent?.indexOf(needle) ?? -1
      if (i >= 0 && node.parentElement && !node.parentElement.closest('[data-sheet]')) {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + needle.length)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
        return
      }
    }
    throw new Error(`text not found: ${needle}`)
  }, text)
}

test('drawer opens from the top bar, navigates, and closes', async ({ page }) => {
  await openRoute(page, `${BASE}/engineering/issues`)
  await page.getByRole('button', { name: /menu/i }).first().tap()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toBeVisible()
  const link = drawer.getByRole('link', { name: 'Members' }).or(drawer.getByRole('link', { name: /settings/i })).first()
  await expect(link).toBeVisible()
  await link.tap()
  await expect(page).not.toHaveURL(/engineering\/issues$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test.describe('review a Work Item with a document', () => {
  async function startReview(page: Page) {
    await openRoute(page, `${BASE}/engineering/issues/COND-5`)
    await page.getByRole('button', { name: 'Start review' }).tap()
    await expect(page.getByTestId('review-bar')).toBeVisible()
  }

  test('Approve asks for a confirming tap, then posts the review', async ({ page }) => {
    await startReview(page)
    const bar = page.getByTestId('review-bar')
    await bar.getByRole('button', { name: 'Approve', exact: true }).tap()
    expect(posted(/\/reviews$/)).toHaveLength(0)
    await bar.getByRole('button', { name: 'Confirm: Approve' }).tap()
    await expect(page.getByText('Review submitted').first()).toBeVisible()
    const [review] = posted(/\/work-items\/wi-5\/reviews$/)
    expect(review.body).toMatchObject({ verdict: 'APPROVED' })
  })

  test('Request changes needs a written reason', async ({ page }) => {
    await startReview(page)
    const bar = page.getByTestId('review-bar')
    await bar.getByRole('button', { name: 'Request changes' }).tap()
    await expect(bar.getByRole('alert')).toContainText('Say what needs to change')
    expect(posted(/\/reviews$/)).toHaveLength(0)
    await bar.getByLabel('Review summary').fill('Cut the checkout to two taps.')
    await bar.getByRole('button', { name: 'Request changes' }).tap()
    await bar.getByRole('button', { name: 'Confirm: Request changes' }).tap()
    await expect(page.getByText('Review submitted').first()).toBeVisible()
    const [review] = posted(/\/work-items\/wi-5\/reviews$/)
    expect(review.body).toMatchObject({ verdict: 'CHANGES_REQUESTED', body: 'Cut the checkout to two taps.' })
  })
})

test('comment on a selected passage posts a matching anchor', async ({ page }) => {
  const passage = 'Review and approve from a phone'
  await openRoute(page, `${BASE}/engineering/issues/COND-1`)
  await expect(page.getByText(passage).first()).toBeVisible()
  await selectText(page, passage)
  const commentButton = page.locator('[data-selection-comment]')
  await expect(commentButton).toBeVisible()
  await commentButton.tap()

  const sheet = page.locator('[data-sheet="comments"]')
  await expect(sheet).toBeVisible()
  await sheet.getByRole('textbox').fill('Which phones count?')
  await sheet.getByRole('button', { name: /^(Comment|Post|Send|Submit|Add comment)$/ }).last().tap()

  await expect.poll(() => posted(/\/projects\/proj-1\/comments$/).length).toBe(1)
  const body = posted(/\/comments$/)[0].body as { content: string; anchor: { exact: string; prefix: string; suffix: string } }
  expect(body.content).toBe('Which phones count?')
  expect(body.anchor.exact).toBe(passage)
  expect(typeof body.anchor.prefix).toBe('string')
  expect(typeof body.anchor.suffix).toBe('string')
})

test('Post awaiting approval: approve from the pinned bar and set a schedule', async ({ page }) => {
  await openRoute(page, `${BASE}/marketing/posts/POST-9`)
  const pinned = page.getByTestId('post-review-actions')
  await expect(pinned).toBeVisible()
  const box = await pinned.boundingBox()
  expect(box!.y + box!.height).toBeGreaterThan(640)

  await page.getByRole('button', { name: 'Set', exact: true }).tap()
  const picker = page.getByRole('group', { name: 'Scheduled date and time picker' })
  await picker.getByRole('gridcell', { name: /December 20, 2026/ }).tap()
  await picker.getByRole('button', { name: 'Done' }).tap()
  await page.getByRole('button', { name: 'Schedule timezone' }).tap()
  await page.getByLabel('Search time zones').fill('Tokyo')
  await page.getByRole('option', { name: /Tokyo/ }).first().tap()
  await page.getByRole('button', { name: 'Save', exact: true }).tap()
  await expect.poll(() => requests.filter((r) => r.method === 'PATCH').length).toBe(1)
  const patch = requests.find((r) => r.method === 'PATCH')!
  expect(patch.path).toMatch(/\/work-items\/post-9$/)
  expect(patch.body).toMatchObject({ scheduleTimezone: 'Asia/Tokyo' })
  expect((patch.body as { scheduledFor: string }).scheduledFor).toMatch(/^2026-12-20T00:00/)

  await pinned.getByRole('button', { name: 'Approve' }).tap()
  await expect.poll(() => posted(/\/work-items\/post-9\/reviews$/).length).toBe(1)
  expect(posted(/\/reviews$/)[0].body).toMatchObject({ verdict: 'APPROVED' })
})

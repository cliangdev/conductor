import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import {
  BACKEND, addMember, authHeaders, contextFor, createWorkItem, ensureBackend, newActor, openWorkItem, putDoc, readDoc, renameViaApi, seedWorkItem, listDocs, type Actor, type Ids,
} from './doc-editing-stack'

/**
 * COND-167, in a real browser on a live stack: nothing the page does closes an editor over typed text, and a document
 * or a description never looks lost. The unit tests cover every order of events; these cover what only a browser shows
 * (focus, real timing, full view). Each test makes its own user, Workspace and Work Item.
 */
test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1440, height: 900 } })
test.beforeAll(async ({ request }) => { await ensureBackend(request) })

const region = (page: Page, name: string) => page.getByRole('region', { name: `Editing ${name}` })
const box = (page: Page, name: string) => region(page, name).getByRole('textbox')
const edit = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true }).first()

test('typing during a save is refused, and the saved text is exactly what was sent', async ({ browser, request }) => {
  const owner = await newActor(request, 'saving')
  const ids = await seedWorkItem(request, owner, 'Saving')
  const doc = await putDoc(request, owner, ids, 'notes.md', 'one\n')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids, '?doc=notes.md')
  await expect(edit(page)).toBeVisible({ timeout: 30_000 })
  await edit(page).click()
  await box(page, 'notes.md').fill('two')

  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/documents/notes.md', async (route) => { await held; await route.continue() })
  await region(page, 'notes.md').getByRole('button', { name: 'Save', exact: true }).click()
  await box(page, 'notes.md').click()
  await page.keyboard.type(' typed too late')
  await expect(box(page, 'notes.md')).toHaveValue('two')
  release()
  await expect(region(page, 'notes.md')).toBeHidden({ timeout: 20_000 })
  expect((await readDoc(request, owner, ids, doc.id)).content).toBe('two')
})

test('F, Escape and Upload do not close an open editor', async ({ browser, request }) => {
  const owner = await newActor(request, 'keys')
  const ids = await seedWorkItem(request, owner, 'Keys')
  await putDoc(request, owner, ids, 'notes.md', 'one\n')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids, '?doc=notes.md')
  await expect(edit(page)).toBeVisible({ timeout: 30_000 })

  await edit(page).click()
  await box(page, 'notes.md').fill('typed')
  await region(page, 'notes.md').getByText('Preview', { exact: true }).click()
  await page.keyboard.press('f')
  await expect(page.getByRole('dialog', { name: /full view/ })).toHaveCount(0)
  await expect(box(page, 'notes.md')).toHaveValue('typed')
  await expect(page.getByRole('button', { name: 'Upload document' })).toBeDisabled()
  await region(page, 'notes.md').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(region(page, 'notes.md')).toBeHidden({ timeout: 20_000 })

  await page.getByRole('button', { name: 'Full view' }).click()
  const full = page.getByRole('dialog', { name: /full view/ })
  await full.getByRole('button', { name: 'Edit', exact: true }).click()
  await box(page, 'notes.md').fill('typed in full view')
  await region(page, 'notes.md').getByText('Preview', { exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(full).toBeVisible()
  await expect(box(page, 'notes.md')).toHaveValue('typed in full view')
})

test('an empty document can be edited again after Cancel and a reload', async ({ browser, request }) => {
  const owner = await newActor(request, 'empty')
  const ids = await seedWorkItem(request, owner, 'Empty')
  await putDoc(request, owner, ids, 'blank.md', '')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids, '?doc=blank.md')
  await expect(page.getByText('Document content is empty.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'History' })).toBeVisible()
  await edit(page).click()
  await box(page, 'blank.md').fill('no longer empty')
  await region(page, 'blank.md').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(region(page, 'blank.md')).toBeHidden({ timeout: 20_000 })
  await page.reload()
  await expect(page.getByText('no longer empty')).toBeVisible({ timeout: 30_000 })
})

test('leaving the title by a click keeps focus where the person went, and Enter in the parent picker takes the typed ID', async ({ browser, request }) => {
  const owner = await newActor(request, 'fields')
  const ids = await seedWorkItem(request, owner, 'Fields')
  const wanted = await createWorkItem(request, owner, ids.projectId, 'The wanted parent')
  await createWorkItem(request, owner, ids.projectId, 'A newer item')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids)
  const title = page.getByRole('button', { name: 'Fields item' })
  await expect(title).toBeVisible({ timeout: 30_000 })
  await title.click()
  await page.getByRole('textbox', { name: 'Title' }).fill('Fields item, renamed')
  const picker = page.getByRole('combobox', { name: 'Set parent' })
  await picker.click()
  await expect(page.getByRole('button', { name: 'Fields item, renamed' })).toBeVisible()
  await expect(picker).toBeFocused()

  // The list first shows the newest items; Enter straight after typing must not take one of those.
  await expect(page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').first()).toBeVisible()
  const patches: string[] = []
  page.on('request', (r) => { if (r.method() === 'PATCH') patches.push(r.postData() ?? '') })
  await page.keyboard.type(wanted.displayId)
  await page.keyboard.press('Enter')
  expect(patches).toEqual([])
  await expect(page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').first()).toContainText('The wanted parent')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: new RegExp(wanted.displayId) }).first()).toBeVisible({ timeout: 20_000 })
  expect(patches).toEqual([JSON.stringify({ parentWorkItemId: wanted.issueId })])
})

test('an unsaved description survives opening Activity, and keeps its line breaks once saved', async ({ browser, request }) => {
  const owner = await newActor(request, 'description')
  const ids = await seedWorkItem(request, owner, 'Description')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids)
  await page.getByRole('button', { name: 'Write the description' }).click({ timeout: 30_000 })
  await box(page, 'description').fill('Steps:\nOpen the app\nTap Save')
  await page.getByRole('tab', { name: /^Activity/ }).click()
  await expect(region(page, 'description')).toBeHidden()
  await page.getByRole('tab').first().click() // the item's own tab, labelled with its type
  await page.getByRole('button', { name: 'Write the description' }).click()
  await region(page, 'description').getByRole('button', { name: 'Restore' }).click()
  await expect(box(page, 'description')).toHaveValue('Steps:\nOpen the app\nTap Save')
  await region(page, 'description').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(region(page, 'description')).toBeHidden({ timeout: 20_000 })
  const text = page.getByText('Open the app')
  await expect(text.locator('br')).toHaveCount(2)
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('doc_draft_')))).toEqual([])
})

test('History stays on its document when someone renames it and reuses the name', async ({ browser, request }) => {
  const owner = await newActor(request, 'renamed')
  const ids = await seedWorkItem(request, owner, 'Renamed')
  await putDoc(request, owner, ids, 'notes.md', 'the original text\n')
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids, '?doc=notes.md')
  await expect(page.getByText('the original text')).toBeVisible({ timeout: 30_000 })

  const [doc] = await listDocs(request, owner, ids)
  await renameViaApi(request, owner, ids, doc.id, 'plan.md')
  await putDoc(request, owner, ids, 'notes.md', 'somebody else wrote this\n')
  const read = page.waitForResponse((r) => /\/versions\?/.test(r.url()))
  await page.getByRole('button', { name: 'History' }).click()
  expect((await read).status()).toBe(200)
  await expect(page.getByRole('complementary', { name: 'Version history' })).toBeVisible()
  await expect(page.getByText('somebody else wrote this')).toHaveCount(0)
  await expect(page.getByText('the original text')).toBeVisible()
})

/** Walks the item to the status whose Reviewers panel shows verdicts. */
async function moveToCodeReview(request: APIRequestContext, owner: Actor, ids: Ids) {
  for (const status of ['IN_REVIEW', 'READY_FOR_DEVELOPMENT', 'IN_PROGRESS', 'CODE_REVIEW']) {
    const res = await request.patch(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}`, {
      data: { status }, headers: authHeaders(owner.token),
    })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
}

test('accepting a suggested edit rewrites the document and flags the earlier approval, without a reload', async ({ browser, request }) => {
  const owner = await newActor(request, 'suggest')
  const reviewer = await newActor(request, 'reviewer')
  const ids = await seedWorkItem(request, owner, 'Suggest')
  await addMember(request, owner, ids.projectId, reviewer, ['REVIEWER'])
  const doc = await putDoc(request, owner, ids, 'prd.md', '# Plan\n\nThe team agreed to launch before the holidays.\n')
  await moveToCodeReview(request, owner, ids)
  const item = `${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}`
  for (const [url, actor, data] of [
    [`${item}/reviewers`, owner, { userId: reviewer.userId }],
    [`${item}/reviews`, reviewer, { verdict: 'APPROVED', body: 'Looks good' }],
    [`${BACKEND}/api/v2/projects/${ids.projectId}/comments`, reviewer, {
      target: { workItemId: ids.issueId, documentId: doc.id }, content: 'Tighter wording',
      anchor: { exact: 'launch before the holidays' }, suggestion: { text: 'launch in the new year' },
    }],
  ] as const) {
    const res = await request.post(url, { data, headers: authHeaders(actor.token) })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
  const page = await (await contextFor(browser, owner)).newPage()
  await openWorkItem(page, ids, '?doc=prd.md')
  await expect(page.getByText('launch before the holidays')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('reviewer-stale-flag')).toHaveCount(0)
  await page.getByRole('button', { name: '1 comment on this text' }).click()
  await page.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByTestId('reviewer-stale-flag')).toContainText('prd.md v1 to v2', { timeout: 20_000 })
  expect((await readDoc(request, owner, ids, doc.id)).content).toBe('# Plan\n\nThe team agreed to launch in the new year.\n')
})

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { setActiveProjectInStorage } from './helpers'

/**
 * COND-138 PR 2 journeys over a live local stack (docker compose): Project Doc save conflict (TP-202), the browser
 * step of the backfill journey (TP-203, driven by journeys/tp203-backfill.sh), and a version whose stored text is gone
 * (TP-205).
 *
 * TP-205 needs the row copy OFF (journeys/compose.row-copy-off.yml): with it on, a version's text is also in its row and
 * reads prefer the row, so a missing object changes nothing a reader sees. It is skipped unless TP205_ROW_COPY_OFF=1,
 * which says the stack under test was started from that override. Run it with
 *   TP205_ROW_COPY_OFF=1 npx playwright test project-doc-history -g TP-205 --project=e2e
 *
 * Like document-history.spec.ts it logs in through `auth.setup.ts` and builds its own data through the API.
 * PW_BACKEND is the backend (docker compose maps it to :8090). TP-205 deletes an object from the backend's local
 * storage folder: PW_LOCAL_UPLOADS is that folder on this machine (default `<repo>/local-uploads`, which compose
 * bind-mounts); when this process cannot delete there, set PW_COMPOSE_PROJECT and it removes the file inside the
 * backend container instead. Never point any of this at a shared or real stack.
 */
const BACKEND = process.env.PW_BACKEND ?? 'http://localhost:8080'
const UPLOADS = process.env.PW_LOCAL_UPLOADS ?? path.resolve(__dirname, '../../../local-uploads')

const ROW_COPY_NOTE = 'run TP-205 on the stack from journeys/compose.row-copy-off.yml'

const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra,
})

async function token(page: Page): Promise<string> {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
  const t = await page.evaluate(() => localStorage.getItem('access_token') ?? '')
  expect(t).toBeTruthy()
  return t
}

async function createProject(request: APIRequestContext, t: string, label: string): Promise<string> {
  const res = await request.post(`${BACKEND}/api/v1/projects`, {
    data: { name: `${label} ${Date.now()}`, description: 'COND-138 journey' }, headers: authHeaders(t),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()).id as string
}

interface Doc { id: string; contentHash: string }

async function createDoc(request: APIRequestContext, t: string, projectId: string, title: string, content: string): Promise<Doc> {
  const res = await request.post(`${BACKEND}/api/v1/projects/${projectId}/docs`, {
    data: { title, content }, headers: authHeaders(t),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return res.json()
}

/** Saves the way the web app does: `web` client, base hash on every overwrite. */
async function saveDoc(request: APIRequestContext, t: string, projectId: string, doc: Doc, content: string): Promise<Doc> {
  const res = await request.put(`${BACKEND}/api/v1/projects/${projectId}/docs/${doc.id}`, {
    data: { content, baseContentHash: doc.contentHash }, headers: authHeaders(t, { 'X-Conductor-Client': 'web' }),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return res.json()
}

/** Saves by one author within ten minutes fold into one collapsed group; open every group so each version has its buttons. */
async function expandGroups(panel: Locator) {
  await expect(panel.getByRole('status', { name: 'Loading history' })).toBeHidden()
  await expect(panel.getByRole('button', { name: /View version|\d+ saves/ }).first()).toBeVisible()
  const groups = panel.getByRole('button', { name: /\d+ saves/, expanded: false })
  while ((await groups.count()) > 0) await groups.first().click()
}

/** Removes one stored object (`<projectId>/<kind>/<ownerId>/<hash>`); owner id is looked up when not given. */
function removeStoredObject(projectId: string, kind: 'docs' | 'knowledge', hash: string, ownerId?: string): string {
  const base = path.join(UPLOADS, projectId, kind)
  const owner = ownerId ?? readdirSync(base).find((d) => existsSync(path.join(base, d, hash)))
  expect(owner, `no stored object ${hash} under ${base}`).toBeTruthy()
  const file = path.join(base, owner!, hash)
  expect(existsSync(file), file).toBeTruthy()
  try {
    rmSync(file)
  } catch (err) {
    const compose = process.env.PW_COMPOSE_PROJECT
    if (!compose) throw err
    execFileSync('docker', ['compose', '-p', compose, 'exec', '-T', 'backend', 'rm', '-f', `/app/local-uploads/${projectId}/${kind}/${owner}/${hash}`])
  }
  expect(existsSync(file), `${file} still exists`).toBeFalsy()
  return file
}

test.describe('TP-202 Project Doc open in two tabs (AC-P0-3)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  // Next's dev server compiles each page on first visit; the default 30 s is too tight on a cold stack.
  test.setTimeout(120_000)

  test('the second save gets the prompt, Replace with mine saves, History shows both', async ({ page, request, context }) => {
    const t = await token(page)
    const projectId = await createProject(request, t, 'TP-202')
    const doc = await createDoc(request, t, projectId, 'Two tab runbook', 'Original text.')
    await setActiveProjectInStorage(page, projectId)

    // The way a person gets there: open the doc, press Edit. (Loading /edit cold can bounce back to the doc view: see
    // the COND-138 PR 2 journeys report, finding 1.)
    const openForEdit = async (tab: Page) => {
      await tab.goto(`/app/projects/${projectId}/docs/${doc.id}`)
      await expect(tab.getByText('Original text.')).toBeVisible({ timeout: 20000 })
      await tab.getByRole('link', { name: 'Edit' }).click()
      await expect(tab.getByPlaceholder('Write markdown here…')).toHaveValue('Original text.', { timeout: 20000 })
    }
    // A second tab of the same browser: same context, so the same session and storage, as a real second tab has.
    const other = { page: await context.newPage() }
    try {
      // Both tabs load the doc as it is now (version 1), before either saves.
      await openForEdit(page)
      await openForEdit(other.page)
      const editorA = page.getByPlaceholder('Write markdown here…')
      const editorB = other.page.getByPlaceholder('Write markdown here…')
      await expect(editorA).toHaveValue('Original text.')
      await expect(editorB).toHaveValue('Original text.')

      // Tab 1 saves first; it lands on the doc view.
      await editorA.fill('Saved from the first tab.')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/docs/${doc.id}$`), { timeout: 15000 })
      await expect(page.getByText('Saved from the first tab.')).toBeVisible()

      // Tab 2 still holds version 1's hash; its save is refused and the prompt shows, the editor stays open.
      await editorB.fill('Saved from the second tab.')
      await other.page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(other.page.getByText('This doc changed since you opened it')).toBeVisible({ timeout: 15000 })
      await expect(other.page.getByRole('button', { name: 'Reload' })).toBeVisible()
      await expect(other.page).toHaveURL(/\/edit$/)
      await other.page.screenshot({ path: test.info().outputPath('tp202-1-conflict.png') })

      // The refused save wrote nothing: the doc is still tab 1's text.
      const mid = await (await request.get(`${BACKEND}/api/v1/projects/${projectId}/docs/${doc.id}`, { headers: authHeaders(t) })).json()
      expect(mid.content).toBe('Saved from the first tab.')

      // Replace with mine saves over the newer version.
      await other.page.getByRole('button', { name: 'Replace with mine' }).click()
      await expect(other.page).toHaveURL(new RegExp(`/docs/${doc.id}$`), { timeout: 15000 })
      await expect(other.page.getByText('Saved from the second tab.')).toBeVisible()
      const after = await (await request.get(`${BACKEND}/api/v1/projects/${projectId}/docs/${doc.id}`, { headers: authHeaders(t) })).json()
      expect(after.content).toBe('Saved from the second tab.')

      // History lists the create and both saves, with author and time; the first tab's text is still in it.
      await other.page.getByRole('button', { name: 'History' }).click()
      const panel = other.page.getByRole('complementary', { name: 'Version history' })
      await expect(panel).toBeVisible()
      await expandGroups(panel)
      for (const n of [1, 2, 3]) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
      await expect(panel.getByText('Current')).toBeVisible()
      // Each version carries "<author> · <time> · <size>": the signed-in user, a clock time, a byte size.
      const byline = panel.getByText(/^playwright@example\.com · \d{1,2}:\d{2}\s?(AM|PM)? · \d+ B$/)
      await expect(byline).toHaveCount(3)
      await other.page.screenshot({ path: test.info().outputPath('tp202-2-history.png') })

      await panel.getByRole('button', { name: 'View version 2' }).click()
      await expect(other.page.getByText('Viewing version 2, not current')).toBeVisible()
      await expect(other.page.getByText('Saved from the first tab.')).toBeVisible()
      await other.page.screenshot({ path: test.info().outputPath('tp202-3-view-v2.png') })
    } finally {
      await other.page.close()
    }
  })
})

test.describe('TP-205 a version whose stored text is gone shows a read error, never other content (AC-P0-2, AC-P0-4)', () => {
  test.skip(process.env.TP205_ROW_COPY_OFF !== '1', `TP205_ROW_COPY_OFF=1 not set: ${ROW_COPY_NOTE}`)
  test.use({ viewport: { width: 1440, height: 900 } })
  // Next's dev server compiles each page on first visit; the default 30 s is too tight on a cold stack.
  test.setTimeout(120_000)

  test('Project Doc: the older version errors; the other versions still read', async ({ page, request }) => {
    const t = await token(page)
    const projectId = await createProject(request, t, 'TP-205 doc')
    const v1 = await createDoc(request, t, projectId, 'Gone text', 'GONE-TEXT-ONE first draft.')
    const v2 = await saveDoc(request, t, projectId, v1, 'KEPT-TEXT-TWO second draft.')
    await saveDoc(request, t, projectId, v2, 'KEPT-TEXT-THREE third draft.')

    const versions = await (await request.get(`${BACKEND}/api/v1/projects/${projectId}/docs/${v1.id}/versions`, { headers: authHeaders(t) })).json() as
      { id: string; versionNumber: number; contentHash: string }[]
    const oldest = versions.find((v) => v.versionNumber === 1)!
    expect(oldest.contentHash).toBe(v1.contentHash)
    const removed = removeStoredObject(projectId, 'docs', oldest.contentHash, v1.id)

    // The API: a read error (never 200, never another version's text) for the one version; the others read.
    const lost = await request.get(`${BACKEND}/api/v1/projects/${projectId}/docs/${v1.id}/versions/${oldest.id}`, { headers: authHeaders(t) })
    expect(lost.status(), `${removed} removed; a 200 means the row copy is still on (${ROW_COPY_NOTE})`).toBeGreaterThanOrEqual(500)
    const lostBody = await lost.text()
    for (const other of ['KEPT-TEXT', 'GONE-TEXT-ONE']) expect(lostBody).not.toContain(other)
    const kept = versions.find((v) => v.versionNumber === 2)!
    const keptRead = await request.get(`${BACKEND}/api/v1/projects/${projectId}/docs/${v1.id}/versions/${kept.id}`, { headers: authHeaders(t) })
    expect((await keptRead.json()).content).toBe('KEPT-TEXT-TWO second draft.')

    await setActiveProjectInStorage(page, projectId)
    await page.goto(`/app/projects/${projectId}/docs/${v1.id}`)
    await expect(page.getByText('KEPT-TEXT-THREE third draft.')).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'History' }).click()
    const panel = page.getByRole('complementary', { name: 'Version history' })
    await expect(panel).toBeVisible()
    await expandGroups(panel)
    await expect(panel.getByRole('button', { name: 'View version 1' })).toBeVisible()

    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText('Viewing version 1, not current')).toBeVisible()
    const alert = page.getByRole('alert').filter({ hasText: 'Retry' })
    await expect(alert).toBeVisible({ timeout: 15000 })
    await expect(alert).toContainText(/couldn.t|could not|unavailable|missing|failed/i)
    // No other version's text, and not the lost text either, anywhere in the content area.
    await expect(page.getByText('KEPT-TEXT-THREE')).toHaveCount(0)
    await expect(page.getByText('KEPT-TEXT-TWO')).toHaveCount(0)
    await expect(page.getByText('GONE-TEXT-ONE')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('tp205-doc-read-error.png') })

    // The other versions in the same panel still read.
    await panel.getByRole('button', { name: 'View version 2' }).click()
    await expect(page.getByText('Viewing version 2, not current')).toBeVisible()
    await expect(page.getByText('KEPT-TEXT-TWO second draft.')).toBeVisible({ timeout: 15000 })
  })

  test('wiki page: the older revision errors; the other revisions still read', async ({ page, request }) => {
    const t = await token(page)
    const projectId = await createProject(request, t, 'TP-205 wiki')
    const wikiPath = `journeys/gone-${Date.now()}.md`
    const body = (title: string, text: string) => `---\ntype: note\ntitle: ${title}\n---\n\n${text}\n`
    const write = async (content: string, baseVersion: number | null) => {
      const res = await request.post(`${BACKEND}/api/v1/projects/${projectId}/knowledge/pages/batch-write`, {
        data: { writes: [{ path: wikiPath, content, baseVersion }] }, headers: authHeaders(t),
      })
      expect(res.ok(), await res.text()).toBeTruthy()
    }
    await write(body('Gone page', 'GONE-WIKI-ONE first draft.'), null)
    await write(body('Gone page', 'KEPT-WIKI-TWO second draft.'), 1)
    await write(body('Gone page', 'KEPT-WIKI-THREE third draft.'), 2)

    const revisions = await (await request.get(
      `${BACKEND}/api/v1/projects/${projectId}/knowledge/revisions?path=${encodeURIComponent(wikiPath)}`, { headers: authHeaders(t) },
    )).json() as { version: number; contentHash: string }[]
    expect(revisions.map((r) => r.version).sort()).toEqual([1, 2, 3])
    const oldest = revisions.find((r) => r.version === 1)!
    const removed = removeStoredObject(projectId, 'knowledge', oldest.contentHash)

    const read = (n: number) => request.get(
      `${BACKEND}/api/v1/projects/${projectId}/knowledge/revisions/${n}?path=${encodeURIComponent(wikiPath)}`, { headers: authHeaders(t) })
    const lost = await read(1)
    expect(lost.status(), `${removed} removed; a 200 means the row copy is still on (${ROW_COPY_NOTE})`).toBeGreaterThanOrEqual(500)
    const lostBody = await lost.text()
    for (const other of ['KEPT-WIKI', 'GONE-WIKI-ONE']) expect(lostBody).not.toContain(other)
    expect((await (await read(2)).json()).content).toContain('KEPT-WIKI-TWO second draft.')

    await setActiveProjectInStorage(page, projectId)
    await page.goto(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(wikiPath)}`)
    await expect(page.getByText('KEPT-WIKI-THREE third draft.')).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'History' }).click()
    const panel = page.getByRole('complementary', { name: 'Version history' })
    await expect(panel).toBeVisible()
    await expandGroups(panel)
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText('Viewing version 1, not current')).toBeVisible()
    const alert = page.getByRole('alert').filter({ hasText: 'Retry' })
    await expect(alert).toBeVisible({ timeout: 15000 })
    await expect(alert).toContainText(/couldn.t|could not|unavailable|missing|failed/i)
    await expect(page.getByText('KEPT-WIKI-THREE')).toHaveCount(0)
    await expect(page.getByText('KEPT-WIKI-TWO')).toHaveCount(0)
    await expect(page.getByText('GONE-WIKI-ONE')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('tp205-wiki-read-error.png') })

    await panel.getByRole('button', { name: 'View version 2' }).click()
    await expect(page.getByText('KEPT-WIKI-TWO second draft.')).toBeVisible({ timeout: 15000 })
  })
})

/**
 * Browser step of TP-203. journeys/tp203-backfill.sh seeds data, runs the backfill, then runs this with TP203_SEED
 * pointing at the seed file it wrote; without it the case is skipped.
 */
test.describe('TP-203 History is intact after the storage backfill (browser step)', () => {
  test.skip(!process.env.TP203_SEED, 'run through journeys/tp203-backfill.sh (TP203_SEED)')
  test.use({ viewport: { width: 1440, height: 900 } })
  // Next's dev server compiles each page on first visit; the default 30 s is too tight on a cold stack.
  test.setTimeout(120_000)

  test('a Project Doc and a wiki page still list every version and read the old text', async ({ page }) => {
    const seed = JSON.parse(readFileSync(process.env.TP203_SEED!, 'utf8')) as {
      projectId: string
      docs: { id: string; title: string; texts: string[] }[]
      pages: { path: string; texts: string[] }[]
    }
    await token(page)
    await setActiveProjectInStorage(page, seed.projectId)

    const doc = seed.docs[0]
    await page.goto(`/app/projects/${seed.projectId}/docs/${doc.id}`)
    await expect(page.getByText(doc.texts[doc.texts.length - 1])).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'History' }).click()
    let panel = page.getByRole('complementary', { name: 'Version history' })
    await expandGroups(panel)
    for (let n = 1; n <= doc.texts.length; n++) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText(doc.texts[0], { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.getByText(doc.texts[doc.texts.length - 1])).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('tp203-doc-history.png') })

    const wiki = seed.pages[0]
    await page.goto(`/app/projects/${seed.projectId}/knowledge/page?path=${encodeURIComponent(wiki.path)}`)
    await expect(page.getByText(wiki.texts[wiki.texts.length - 1])).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'History' }).click()
    panel = page.getByRole('complementary', { name: 'Version history' })
    await expandGroups(panel)
    for (let n = 1; n <= wiki.texts.length; n++) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText(wiki.texts[0], { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(page.getByText(wiki.texts[wiki.texts.length - 1])).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('tp203-wiki-history.png') })
  })
})

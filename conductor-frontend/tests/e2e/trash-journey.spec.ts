import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { setActiveProjectInStorage } from './helpers'

/**
 * COND-138 TP-204 (AC-P0-8 Trash, AC-P1-1 permanent delete): a Project Doc, a Work Item document and a wiki page are
 * deleted, restored from the Workspace Trash page with their History intact, deleted again, aged past the 720 h
 * retention in SQL, and purged by the real `trash-purge` job; then every row, version, stored object, Trash listing
 * and URL is gone. Optionally an Admin permanently deletes a fourth item from the Trash page.
 *
 * Local docker compose stack ONLY (never a shared or real one). Needs:
 *   PW_BACKEND          the backend (compose maps it to :8090)
 *   PW_COMPOSE_PROJECT  the compose project name (SQL runs in its `db` container; the backend is restarted in it)
 *   PW_LOCAL_UPLOADS    the folder the backend's local storage is bind-mounted from (default `<repo>/local-uploads`)
 * Without PW_COMPOSE_PROJECT the case is skipped.
 *
 * Running the purge: POST /internal/v1/scheduler/jobs/trash-purge accepts only a Google-signed OIDC token, which a
 * local stack cannot mint. In-app mode fires the same job body from its own cron (04:07 in the JVM's zone), so the
 * spec clears the job's lease row and restarts the backend with its zone shifted (journeys/compose.trash-purge-tz.yml)
 * so 04:07 falls about two minutes ahead, then waits for the job's "Trash purge:" log line. The default configuration
 * is restored afterwards.
 *
 * Safety: the purge removes EVERY row trashed more than 720 h ago in the stack's database, so the spec refuses to run
 * unless PW_BACKEND is localhost and the compose project name starts with `cond138-` (override: TP204_ALLOW_ANY_PROJECT=1),
 * and it fails before the purge if any row other than its own three is already that old.
 *
 * Restore: the restart afterwards runs `docker compose up` with docker-compose.yml alone, which silently resets any other
 * override the project was started with (for example journeys/compose.row-copy-off.yml): re-apply it after the run.
 */
const BACKEND = process.env.PW_BACKEND ?? 'http://localhost:8080'
const COMPOSE = process.env.PW_COMPOSE_PROJECT
const UPLOADS = process.env.PW_LOCAL_UPLOADS ?? path.resolve(__dirname, '../../../local-uploads')
const ROOT = path.resolve(__dirname, '../../..')
const COMPOSE_FILE = path.join(ROOT, 'docker-compose.yml')
const TZ_OVERRIDE = path.join(__dirname, 'journeys/compose.trash-purge-tz.yml')

const LOCAL_BACKEND = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
/** Throws unless the stack looks like a throwaway local one: the purge deletes by age across the whole database. */
function assertThrowawayStack() {
  if (!LOCAL_BACKEND.test(BACKEND)) throw new Error(`Refusing to run against ${BACKEND}: local stack only`)
  if (!COMPOSE!.startsWith('cond138-') && process.env.TP204_ALLOW_ANY_PROJECT !== '1') {
    throw new Error(`Refusing compose project "${COMPOSE}": the trash purge deletes every row trashed over 720 h ago in its database. `
      + 'Use a project named cond138-*, or set TP204_ALLOW_ANY_PROJECT=1 if this stack is disposable.')
  }
}

const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra,
})

function dc(args: string[], env: Record<string, string> = {}): string {
  return execFileSync('docker', ['compose', '-p', COMPOSE!, '-f', COMPOSE_FILE, ...args], {
    encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024,
  })
}

/** One value out of the compose stack's database. */
function sql(query: string): string {
  return dc(['exec', '-T', 'db', 'psql', '-U', 'conductor', '-d', 'conductor', '-At', '-c', query]).trim()
}

const count = (query: string) => Number(sql(query))

async function token(page: Page): Promise<string> {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
  const t = await page.evaluate(() => localStorage.getItem('access_token') ?? '')
  expect(t).toBeTruthy()
  return t
}

async function expandGroups(panel: Locator) {
  await expect(panel.getByRole('status', { name: 'Loading history' })).toBeHidden()
  await expect(panel.getByRole('button', { name: /View version|\d+ saves/ }).first()).toBeVisible()
  const groups = panel.getByRole('button', { name: /\d+ saves/, expanded: false })
  while ((await groups.count()) > 0) await groups.first().click()
}

/** The folder a kind keeps one item's objects in, relative to the storage root. */
const folderOf = (parts: string[]) => path.join(UPLOADS, ...parts)
/** Files under a folder, however deep; 0 when the folder is gone. */
function filesUnder(dir: string): number {
  if (!existsSync(dir)) return 0
  return readdirSync(dir, { withFileTypes: true }).reduce(
    (n, e) => n + (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : 1), 0)
}

const wikiBody = (title: string, text: string) => `---\ntype: note\ntitle: ${title}\n---\n\n${text}\n`

interface Journey {
  projectId: string
  doc: { id: string; title: string; texts: string[] }
  wi: { issueId: string; displayId: string; docId: string; filename: string; texts: string[] }
  wiki: { id: string; path: string; title: string; texts: string[] }
}

test.describe('TP-204 Trash: delete, restore, delete, purge (AC-P0-8, AC-P1-1)', () => {
  test.skip(!COMPOSE, 'needs the local compose stack: set PW_COMPOSE_PROJECT (see the header)')
  test.use({ viewport: { width: 1440, height: 900 } })
  // Next's dev server compiles each page on first visit; the purge waits for a cron tick a couple of minutes away.
  test.setTimeout(900_000)

  const get = async (request: APIRequestContext, t: string, url: string) => request.get(`${BACKEND}${url}`, { headers: authHeaders(t) })

  test('three kinds go to the Trash, come back whole, and a purge past 720 h removes every trace', async ({ page, request }) => {
    assertThrowawayStack()
    const t = await token(page)
    const stamp = Date.now()
    const out = (name: string) => test.info().outputPath(name)

    // ---- 1. real content, with history, in all three places -------------------------------------------------------
    const project = await (await request.post(`${BACKEND}/api/v1/projects`, {
      data: { name: `TP-204 ${stamp}`, description: 'COND-138 journey' }, headers: authHeaders(t),
    })).json()
    const projectId = project.id as string
    await setActiveProjectInStorage(page, projectId)

    const docTexts = [`TRASH-DOC-ONE first draft ${stamp}`, `TRASH-DOC-TWO second draft ${stamp}`]
    const docTitle = `Trash runbook ${stamp}`
    const created = await (await request.post(`${BACKEND}/api/v1/projects/${projectId}/docs`, {
      data: { title: docTitle, content: docTexts[0] }, headers: authHeaders(t),
    })).json() as { id: string; contentHash: string }
    const docId = created.id
    const saved = await request.put(`${BACKEND}/api/v1/projects/${projectId}/docs/${docId}`, {
      data: { content: docTexts[1], baseContentHash: created.contentHash }, headers: authHeaders(t, { 'X-Conductor-Client': 'web' }),
    })
    expect(saved.ok(), await saved.text()).toBeTruthy()

    const issueRes = await request.post(`${BACKEND}/api/v2/projects/${projectId}/work-items`, {
      data: { workflow: 'ENGINEERING', type: 'PRD', title: `TP-204 PRD ${stamp}` }, headers: authHeaders(t),
    })
    expect(issueRes.ok(), await issueRes.text()).toBeTruthy()
    const issue = await issueRes.json() as { id: string; displayId: string }
    const filename = `trash-notes-${stamp}.md`
    const wiTexts = [`TRASH-WI-ONE first draft ${stamp}`, `TRASH-WI-TWO second draft ${stamp}`]
    let wiDoc = { id: '', contentHash: undefined as string | undefined }
    for (const text of wiTexts) {
      const res = await request.put(`${BACKEND}/api/v2/projects/${projectId}/work-items/${issue.id}/documents/${filename}`, {
        data: { content: text, contentType: 'text/markdown', baseContentHash: wiDoc.contentHash },
        headers: authHeaders(t, { 'X-Conductor-Client': 'web' }),
      })
      expect(res.ok(), await res.text()).toBeTruthy()
      wiDoc = await res.json()
    }

    const wikiPath = `journeys/trash-${stamp}.md`
    const wikiTitle = `Trash page ${stamp}`
    const wikiTexts = [`TRASH-WIKI-ONE first draft ${stamp}`, `TRASH-WIKI-TWO second draft ${stamp}`]
    for (const [i, text] of wikiTexts.entries()) {
      const res = await request.post(`${BACKEND}/api/v1/projects/${projectId}/knowledge/pages/batch-write`, {
        data: { writes: [{ path: wikiPath, content: wikiBody(wikiTitle, text), baseVersion: i === 0 ? null : i }] }, headers: authHeaders(t),
      })
      expect(res.ok(), await res.text()).toBeTruthy()
    }
    const wikiId = sql(`select id from knowledge_pages where project_id = '${projectId}' and path = '${wikiPath}'`)
    expect(wikiId).toBeTruthy()

    const j: Journey = {
      projectId,
      doc: { id: docId, title: docTitle, texts: docTexts },
      wi: { issueId: issue.id, displayId: issue.displayId, docId: wiDoc.id, filename, texts: wiTexts },
      wiki: { id: wikiId, path: wikiPath, title: wikiTitle, texts: wikiTexts },
    }

    const rows = {
      doc: `select count(*) from project_docs where id = '${j.doc.id}'`,
      docVersions: `select count(*) from doc_versions where doc_id = '${j.doc.id}'`,
      wi: `select count(*) from documents where id = '${j.wi.docId}'`,
      wiVersions: `select count(*) from document_versions where document_id = '${j.wi.docId}'`,
      wiki: `select count(*) from knowledge_pages where id = '${j.wiki.id}'`,
      wikiRevisions: `select count(*) from knowledge_page_revisions where page_id = '${j.wiki.id}'`,
    }
    const counts = () => Object.fromEntries(Object.entries(rows).map(([k, q]) => [k, count(q)]))
    const folders = {
      doc: folderOf([projectId, 'docs', j.doc.id]),
      wi: folderOf([projectId, 'issues', j.wi.issueId, j.wi.docId]),
      wiki: folderOf([projectId, 'knowledge', j.wiki.id]),
    }
    const stored = () => ({ doc: filesUnder(folders.doc), wi: filesUnder(folders.wi), wiki: filesUnder(folders.wiki) })

    const before = counts()
    console.log(`TP204 rows before delete: ${JSON.stringify(before)}`)
    console.log(`TP204 stored files before delete: ${JSON.stringify(stored())}`)
    expect(before).toMatchObject({ doc: 1, docVersions: 2, wi: 1, wiVersions: 2, wiki: 1 })
    expect(before.wikiRevisions).toBeGreaterThanOrEqual(2)
    for (const n of Object.values(stored())) expect(n).toBeGreaterThanOrEqual(2)

    const urls = {
      doc: `/api/v1/projects/${projectId}/docs/${j.doc.id}`,
      wi: `/api/v2/projects/${projectId}/work-items/${j.wi.issueId}/documents/${j.wi.docId}`,
      wiki: `/api/v1/projects/${projectId}/knowledge/pages?paths=${encodeURIComponent(j.wiki.path)}`,
    }
    const wikiLive = async () => {
      const res = await get(request, t, urls.wiki)
      return res.ok() ? ((await res.json()) as { path: string; version: number; content: string }[]) : []
    }

    // ---- 2. delete: Project Doc and wiki page in the UI, the Work Item document through the API -------------------
    await page.goto(`/app/projects/${projectId}/docs/${j.doc.id}`)
    await expect(page.getByText(docTexts[1])).toBeVisible({ timeout: 60000 })
    const railRow = page.locator('[data-rail-nav]').filter({ hasText: docTitle })
    await railRow.hover()
    await railRow.getByRole('button', { name: 'Document actions' }).click()
    await page.getByRole('menuitem', { name: 'Move to trash' }).click()
    await expect(page.getByText(`Move "${docTitle}" to the trash?`)).toBeVisible()
    await page.screenshot({ path: out('tp204-1-doc-confirm.png') })
    await page.getByRole('button', { name: 'Move to trash', exact: true }).click()
    await expect.poll(async () => (await get(request, t, urls.doc)).status(), { timeout: 15000 }).toBe(404)

    await page.goto(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(j.wiki.path)}`)
    await expect(page.getByText(wikiTexts[1])).toBeVisible({ timeout: 60000 })
    await page.getByRole('button', { name: 'Not worth filing' }).click()
    await page.locator('#dismiss-reason').fill('Journey: not worth keeping')
    await page.getByRole('button', { name: 'Move to trash', exact: true }).click()
    const viewTrash = page.getByRole('link', { name: 'View trash' })
    await expect(viewTrash).toBeVisible({ timeout: 15000 })
    await page.screenshot({ path: out('tp204-2-wiki-toast.png') })

    const wiDelete = await request.delete(`${BACKEND}/api/v2/projects/${projectId}/work-items/${j.wi.issueId}/documents/${j.wi.docId}`, { headers: authHeaders(t) })
    expect(wiDelete.status(), await wiDelete.text()).toBeLessThan(300)
    expect((await get(request, t, urls.wi)).status()).toBe(404)
    expect(await wikiLive()).toHaveLength(0)

    // ---- 3. the Trash page lists all three; restore each from it ---------------------------------------------------
    await viewTrash.click()
    await expect(page).toHaveURL(new RegExp(`/app/projects/${projectId}/trash$`))
    const trashRow = (name: string) => page.locator('tbody tr').filter({ hasText: name })
    for (const [name, kind] of [[docTitle, 'Doc'], [filename, 'Work Item document'], [wikiTitle, 'Wiki page']] as const) {
      await expect(trashRow(name)).toBeVisible({ timeout: 20000 })
      await expect(trashRow(name)).toContainText(kind)
      // Whole days left, a started day counting (TrashService.daysLeft rounds up): just deleted reads 30; allow 29 for a slow clock edge.
      await expect(trashRow(name)).toContainText(/(?<!\d)(29|30) days left/)
    }
    await page.screenshot({ path: out('tp204-3-trash-three.png') })
    for (const name of [docTitle, filename, wikiTitle]) {
      await trashRow(name).getByRole('button', { name: 'Restore', exact: true }).click()
      await expect(trashRow(name)).toHaveCount(0, { timeout: 15000 })
    }
    await expect(page.getByText('Trash is empty')).toBeVisible()
    await page.screenshot({ path: out('tp204-4-trash-restored-empty.png') })

    // ---- 4. each is live again: content, and History with both versions -------------------------------------------
    expect(await (await get(request, t, urls.doc)).json()).toMatchObject({ content: docTexts[1] })
    expect(await (await get(request, t, urls.wi)).json()).toMatchObject({ content: wiTexts[1] })
    expect((await wikiLive())[0].content).toContain(wikiTexts[1])
    expect(counts()).toMatchObject({ doc: 1, docVersions: 2, wi: 1, wiVersions: 2, wiki: 1 })

    await page.goto(`/app/projects/${projectId}/docs/${j.doc.id}`)
    await expect(page.getByText(docTexts[1])).toBeVisible({ timeout: 30000 })
    await page.getByRole('button', { name: 'History' }).click()
    let panel = page.getByRole('complementary', { name: 'Version history' })
    await expandGroups(panel)
    for (const n of [1, 2]) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText(docTexts[0])).toBeVisible({ timeout: 15000 })
    await page.screenshot({ path: out('tp204-5-doc-restored-history.png') })

    await page.goto(`/app/projects/${projectId}/engineering/issues/${j.wi.displayId}?doc=${filename}`)
    await expect(page.getByText(wiTexts[1])).toBeVisible({ timeout: 60000 })
    await page.locator('#wi-history-button').click()
    panel = page.getByRole('complementary', { name: 'Version history' })
    await expandGroups(panel)
    for (const n of [1, 2]) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText(wiTexts[0])).toBeVisible({ timeout: 15000 })
    await page.screenshot({ path: out('tp204-6-wi-restored-history.png') })

    await page.goto(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(j.wiki.path)}`)
    await expect(page.getByText(wikiTexts[1])).toBeVisible({ timeout: 30000 })
    await page.getByRole('button', { name: 'History' }).click()
    panel = page.getByRole('complementary', { name: 'Version history' })
    await expandGroups(panel)
    for (const n of [1, 2]) await expect(panel.getByRole('button', { name: `View version ${n}` })).toBeVisible()
    await panel.getByRole('button', { name: 'View version 1' }).click()
    await expect(page.getByText(wikiTexts[0])).toBeVisible({ timeout: 15000 })
    await page.screenshot({ path: out('tp204-7-wiki-restored-history.png') })

    // ---- 5. a fourth item: an Admin permanently deletes it from the Trash page (AC-P1-1) --------------------------
    const fourthTitle = `Permanent ${stamp}`
    const fourth = await (await request.post(`${BACKEND}/api/v1/projects/${projectId}/docs`, {
      data: { title: fourthTitle, content: `TRASH-FOURTH ${stamp}` }, headers: authHeaders(t),
    })).json() as { id: string }
    const fourthFolder = folderOf([projectId, 'docs', fourth.id])
    expect(filesUnder(fourthFolder)).toBeGreaterThanOrEqual(1)
    expect((await request.delete(`${BACKEND}/api/v1/projects/${projectId}/docs/${fourth.id}`, { headers: authHeaders(t) })).status()).toBeLessThan(300)
    await page.goto(`/app/projects/${projectId}/trash`)
    await expect(trashRow(fourthTitle)).toBeVisible({ timeout: 20000 })
    await trashRow(fourthTitle).getByRole('button', { name: 'Delete permanently' }).click()
    const confirm = page.getByRole('dialog')
    await expect(confirm).toContainText('This cannot be undone')
    await page.screenshot({ path: out('tp204-8-permanent-confirm.png') })
    await confirm.getByRole('button', { name: 'Delete permanently' }).click()
    await expect(trashRow(fourthTitle)).toHaveCount(0, { timeout: 15000 })
    expect(count(`select count(*) from project_docs where id = '${fourth.id}'`)).toBe(0)
    expect(count(`select count(*) from doc_versions where doc_id = '${fourth.id}'`)).toBe(0)
    expect(filesUnder(fourthFolder)).toBe(0)
    expect((await get(request, t, `/api/v1/projects/${projectId}/docs/${fourth.id}`)).status()).toBe(404)
    console.log('TP204 permanent delete: rows 0, versions 0, files 0, GET 404')

    // ---- 6. delete all three again; the wiki page must be read at its current version first -----------------------
    expect((await request.delete(`${BACKEND}${urls.doc}`, { headers: authHeaders(t) })).status()).toBeLessThan(300)
    expect((await request.delete(`${BACKEND}${urls.wi}`, { headers: authHeaders(t) })).status()).toBeLessThan(300)
    const live = (await wikiLive())[0]
    const dismiss = await request.post(`${BACKEND}/api/v1/projects/${projectId}/knowledge/pages/dismiss`, {
      data: { path: j.wiki.path, baseVersion: live.version, reason: 'Journey: deleted again' }, headers: authHeaders(t),
    })
    expect(dismiss.ok(), await dismiss.text()).toBeTruthy()
    await page.goto(`/app/projects/${projectId}/trash`)
    for (const name of [docTitle, filename, wikiTitle]) await expect(trashRow(name)).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: out('tp204-9-trash-again.png') })
    expect(count(`select count(*) from project_docs where id = '${j.doc.id}' and deleted_at is not null`)).toBe(1)
    expect(count(`select count(*) from documents where id = '${j.wi.docId}' and deleted_at is not null`)).toBe(1)
    expect(count(`select count(*) from knowledge_pages where id = '${j.wiki.id}' and deleted_at is not null`)).toBe(1)

    // ---- 7. age them 721 h, then run the real purge job ----------------------------------------------------------
    const aged = [
      `update project_docs set deleted_at = deleted_at - interval '721 hours' where id = '${j.doc.id}'`,
      `update documents set deleted_at = deleted_at - interval '721 hours' where id = '${j.wi.docId}'`,
      `update knowledge_pages set deleted_at = deleted_at - interval '721 hours' where id = '${j.wiki.id}'`,
    ]
    for (const q of aged) expect(sql(q)).toBe('UPDATE 1')
    console.log(`TP204 rows before purge: ${JSON.stringify(counts())}; stored files: ${JSON.stringify(stored())}`)

    // Nothing but this journey's three rows may be old enough for the purge to take.
    const eligible = sql(`select id from project_docs where deleted_at < now() - interval '720 hours'
      union all select id from documents where deleted_at < now() - interval '720 hours'
      union all select id from knowledge_pages where deleted_at < now() - interval '720 hours'`).split('\n').filter(Boolean).sort()
    expect(eligible, 'rows other than this journey own already past 720 h in trash: refusing to purge them').toEqual([j.doc.id, j.wi.docId, j.wiki.id].sort())

    const healthy = async () => (await request.get(`${BACKEND}/api/v1/health`).catch(() => null))?.ok() ?? false
    const waitHealthy = async (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        if (await healthy()) return true
        await new Promise((r) => setTimeout(r, 3000))
      }
      return false
    }
    const purgeRun = () => dc(['logs', '--no-log-prefix', 'backend']).split('\n').map((l) => /Trash purge: purged=(\d+) failed=(\d+) remaining=(\d+)/.exec(l)).find(Boolean)
    // A cron tick missed because the backend started slowly is a day away, so each attempt picks a tick 4 minutes out,
    // restarts, and if the backend was not healthy with a minute to spare, recomputes and restarts once more.
    const START_MARGIN_MS = 240_000
    let run: RegExpExecArray | null | undefined
    try {
      for (let attempt = 1; attempt <= 2 && !run; attempt++) {
        // The lease row (kept in the database) would otherwise keep the job from starting again within 12 h of its last start.
        sql(`delete from scheduled_job_lease where job_name = 'trash-purge'`)
        // The job's cron is 04:07 in the JVM's zone; pick the zone in which that instant is ~4 minutes from now.
        const fireAt = new Date(Math.ceil((Date.now() + START_MARGIN_MS) / 60_000) * 60_000)
        const utcMinute = fireAt.getUTCHours() * 60 + fireAt.getUTCMinutes()
        let offset = 4 * 60 + 7 - utcMinute // minutes the zone must differ from UTC
        if (offset < -14 * 60) offset += 24 * 60
        const tz = `GMT${offset < 0 ? '-' : '+'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`
        console.log(`TP204 attempt ${attempt}: restarting the backend with ${tz}; trash-purge cron should fire at ${fireAt.toISOString()}`)
        dc(['-f', TZ_OVERRIDE, 'up', '-d', '--no-deps', 'backend'], { TP204_TZ: tz })
        const up = await waitHealthy(180_000)
        if (!up) throw new Error('the backend did not become healthy after the restart')
        if (Date.now() > fireAt.getTime() - 60_000) { console.log('TP204 backend started too late for this tick; retrying'); continue }
        for (const end = fireAt.getTime() + 120_000; Date.now() < end && !run;) {
          run = purgeRun()
          if (!run) await new Promise((r) => setTimeout(r, 5000))
        }
      }
      if (!run) throw new Error('the trash-purge job never logged a run (two attempts)')
      const lines = dc(['logs', '--no-log-prefix', 'backend']).split('\n').filter((l) => /Trash purge:|trash-purge/.test(l))
      console.log(`TP204 purge log:\n${lines.join('\n')}`)
      expect(Number(run[1])).toBe(3)
      expect(Number(run[2])).toBe(0)
      expect(Number(run[3])).toBe(0)
    } finally {
      // Back to the default zone, whatever happened above. A plain bounded loop: nothing here may mask the original error.
      try {
        dc(['up', '-d', '--no-deps', 'backend'])
        await waitHealthy(180_000)
      } catch (restoreErr) {
        console.error(`TP204 could not restore the backend: ${restoreErr}`)
      }
    }

    // ---- 8. nothing is left: rows, versions, stored objects, listing, URLs -------------------------------------
    const after = counts()
    console.log(`TP204 rows after purge: ${JSON.stringify(after)}; stored files: ${JSON.stringify(stored())}`)
    expect(after).toEqual({ doc: 0, docVersions: 0, wi: 0, wiVersions: 0, wiki: 0, wikiRevisions: 0 })
    expect(stored()).toEqual({ doc: 0, wi: 0, wiki: 0 })
    expect(existsSync(folders.doc) || existsSync(folders.wi) || existsSync(folders.wiki)).toBe(false)

    const t2 = await token(page)
    await page.goto(`/app/projects/${projectId}/trash`)
    await expect(page.getByText('Trash is empty')).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: out('tp204-10-trash-empty-after-purge.png') })
    expect((await get(request, t2, urls.doc)).status()).toBe(404)
    expect((await get(request, t2, urls.wi)).status()).toBe(404)
    expect(await wikiLive()).toHaveLength(0)

    const docGone = page.waitForResponse((r) => r.url().endsWith(`/api/v1/projects/${projectId}/docs/${j.doc.id}`) && r.request().method() === 'GET')
    await page.goto(`/app/projects/${projectId}/docs/${j.doc.id}`)
    expect((await docGone).status()).toBe(404)
    await expect(page.getByText(/^Error:/)).toBeVisible({ timeout: 20000 })
    await expect(page.getByText(docTexts[1])).toHaveCount(0)
    await page.screenshot({ path: out('tp204-11-doc-url-gone.png') })
    await page.goto(`/app/projects/${projectId}/knowledge/page?path=${encodeURIComponent(j.wiki.path)}`)
    await expect(page.getByText("This page doesn't exist.")).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: out('tp204-12-wiki-url-gone.png') })
    await page.goto(`/app/projects/${projectId}/engineering/issues/${j.wi.displayId}?doc=${filename}`)
    // The Work Item itself still exists: wait for its page to render (its title) before asserting the document is not shown.
    await expect(page.getByRole('heading', { name: `TP-204 PRD ${stamp}` })).toBeVisible({ timeout: 30000 })
    await page.waitForLoadState('networkidle')
    await expect(page.getByText(wiTexts[1])).toHaveCount(0)
    await expect(page.getByText(wiTexts[0])).toHaveCount(0)
    await page.screenshot({ path: out('tp204-13-wi-url-gone.png') })
  })
})

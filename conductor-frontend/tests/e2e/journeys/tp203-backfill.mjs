// COND-138 TP-203 (API half): seed Project Docs and wiki pages with history, then prove the same reads after the
// storage backfill. Driven by tp203-backfill.sh, which restarts the backend between the two phases.
//   node tp203-backfill.mjs seed <seed.json>     # row copy ON: create data, record searches + every version's text
//   node tp203-backfill.mjs verify <seed.json>   # after the backfill: same searches, same versions, same text
// Env: BACKEND (default http://localhost:8090), JOURNEY_EMAIL (default playwright@example.com). Local stack only.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const BACKEND = process.env.BACKEND ?? 'http://localhost:8090'
const EMAIL = process.env.JOURNEY_EMAIL ?? 'playwright@example.com'
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BACKEND)) throw new Error(`Refusing to run against ${BACKEND}: local stack only`)

const DOCS = 3
const VERSIONS = 4
const QUERIES = ['zebrafruit', 'zebrafruit alpha', 'quokkaberry', 'nosuchwordanywhere']

async function api(method, url, token, body, extraHeaders = {}) {
  const res = await fetch(`${BACKEND}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json()
}

const login = async () => (await api('POST', '/api/v1/auth/local', null, { email: EMAIL, password: 'conductor' })).accessToken

const wikiBody = (title, text) => `---\ntype: note\ntitle: ${title}\n---\n\n${text}\n`

async function search(token, projectId, q, kind) {
  const results = await api('GET', `/api/v1/projects/${projectId}/docs/search?q=${encodeURIComponent(q)}&kind=${kind}`, token)
  return results.map((r) => ({ kind: r.kind, id: r.id, title: r.title, snippet: r.snippet, link: r.link, location: r.location, path: r.path ?? null }))
}

async function searches(token, projectId) {
  const out = {}
  for (const kind of ['all', 'project_doc', 'wiki_page']) {
    for (const q of QUERIES) out[`${kind}|${q}`] = await search(token, projectId, q, kind)
  }
  return out
}

/** Every version of every doc and page: metadata that must not move, and the text each one reads back. */
async function readHistory(token, projectId, docs, pages) {
  const out = { docs: [], pages: [] }
  for (const d of docs) {
    const list = await api('GET', `/api/v1/projects/${projectId}/docs/${d.id}/versions`, token)
    const current = await api('GET', `/api/v1/projects/${projectId}/docs/${d.id}`, token)
    const versions = []
    for (const v of [...list].sort((a, b) => a.versionNumber - b.versionNumber)) {
      const full = await api('GET', `/api/v1/projects/${projectId}/docs/${d.id}/versions/${v.id}`, token)
      versions.push({ number: v.versionNumber, id: v.id, contentHash: v.contentHash, sizeBytes: v.sizeBytes, source: v.source ?? null, authorName: v.authorName, content: full.content })
    }
    out.docs.push({ id: d.id, currentContent: current.content, currentHash: current.contentHash, versions })
  }
  for (const p of pages) {
    const enc = encodeURIComponent(p.path)
    const list = await api('GET', `/api/v1/projects/${projectId}/knowledge/revisions?path=${enc}`, token)
    const versions = []
    for (const r of [...list].sort((a, b) => a.version - b.version)) {
      const full = await api('GET', `/api/v1/projects/${projectId}/knowledge/revisions/${r.version}?path=${enc}`, token)
      versions.push({ number: r.version, contentHash: r.contentHash, sizeBytes: r.sizeBytes ?? null, source: r.source ?? null, content: full.content })
    }
    out.pages.push({ path: p.path, versions })
  }
  return out
}

async function seed(outFile) {
  const token = await login()
  const project = await api('POST', '/api/v1/projects', token, { name: `TP-203 ${Date.now()}`, description: 'COND-138 journey' })
  const docs = []
  for (let d = 1; d <= DOCS; d++) {
    const texts = Array.from({ length: VERSIONS }, (_, k) => `zebrafruit alpha doc${d} version${k + 1}${k === VERSIONS - 1 ? ' quokkaberry' : ''}`)
    let doc = await api('POST', `/api/v1/projects/${project.id}/docs`, token, { title: `Backfill doc ${d}`, content: texts[0] })
    const id = doc.id
    for (let k = 1; k < VERSIONS; k++) {
      doc = await api('PUT', `/api/v1/projects/${project.id}/docs/${id}`, token, { content: texts[k], baseContentHash: doc.contentHash }, { 'X-Conductor-Client': 'web' })
    }
    docs.push({ id, title: `Backfill doc ${d}`, texts })
  }
  const pages = []
  for (let p = 1; p <= DOCS; p++) {
    const wikiPath = `journeys/backfill-${p}.md`
    const texts = Array.from({ length: VERSIONS }, (_, k) => `zebrafruit alpha page${p} revision${k + 1}${k === VERSIONS - 1 ? ' quokkaberry' : ''}`)
    for (let k = 0; k < VERSIONS; k++) {
      await api('POST', `/api/v1/projects/${project.id}/knowledge/pages/batch-write`, token, {
        writes: [{ path: wikiPath, content: wikiBody(`Backfill page ${p}`, texts[k]), baseVersion: k === 0 ? null : k }],
      })
    }
    pages.push({ path: wikiPath, texts })
  }
  const before = { searches: await searches(token, project.id), history: await readHistory(token, project.id, docs, pages) }
  const hits = Object.values(before.searches).reduce((n, r) => n + r.length, 0)
  assert.ok(hits > 0, 'seed: no search returned anything, so the comparison would prove nothing')
  assert.ok(before.searches['all|zebrafruit'].some((r) => r.kind === 'project_doc') && before.searches['all|zebrafruit'].some((r) => r.kind === 'wiki_page'),
    'seed: kind=all must return both Project Docs and wiki pages')
  assert.equal(before.searches['all|nosuchwordanywhere'].length, 0)
  writeFileSync(outFile, JSON.stringify({ projectId: project.id, docs, pages, before }, null, 2))
  console.log(`seeded project ${project.id}: ${DOCS} docs x ${VERSIONS} versions, ${DOCS} pages x ${VERSIONS} revisions, ${hits} search hits recorded`)
}

async function verify(seedFile) {
  const s = JSON.parse(readFileSync(seedFile, 'utf8'))
  const token = await login()
  const after = { searches: await searches(token, s.projectId), history: await readHistory(token, s.projectId, s.docs, s.pages) }
  assert.deepEqual(after.searches, s.before.searches, 'search results changed after the backfill')
  assert.deepEqual(after.history, s.before.history, 'version history (metadata or text) changed after the backfill')
  for (const d of s.docs) {
    const read = after.history.docs.find((x) => x.id === d.id)
    assert.deepEqual(read.versions.map((v) => v.content), d.texts, `doc ${d.id}: versions do not read the saved texts`)
    assert.equal(read.currentContent, d.texts.at(-1))
  }
  for (const p of s.pages) {
    const read = after.history.pages.find((x) => x.path === p.path)
    assert.equal(read.versions.length, p.texts.length)
    read.versions.forEach((v, i) => assert.ok(v.content.includes(p.texts[i]), `page ${p.path} v${i + 1} does not read its text`))
  }
  const hits = Object.values(after.searches).reduce((n, r) => n + r.length, 0)
  const versions = after.history.docs.reduce((n, d) => n + d.versions.length, 0) + after.history.pages.reduce((n, p) => n + p.versions.length, 0)
  console.log(`verified: ${Object.keys(after.searches).length} searches identical (${hits} hits), ${versions} versions/revisions identical and readable`)
}

const [cmd, file] = process.argv.slice(2)
if (!file || !['seed', 'verify'].includes(cmd)) { console.error('usage: tp203-backfill.mjs seed|verify <seed.json>'); process.exit(2) }
await (cmd === 'seed' ? seed(file) : verify(file))

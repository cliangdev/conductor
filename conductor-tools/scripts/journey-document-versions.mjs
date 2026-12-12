// COND-138 end-to-end journeys over the built MCP server and a running local stack.
//   node scripts/journey-document-versions.mjs tp201          # TP-201, asserts and exits non-zero on failure
//   node scripts/journey-document-versions.mjs seed <out.json> # TP-200 setup: a PRD saved three times by MCP
// Env: BACKEND (default http://localhost:8090), JOURNEY_EMAIL (login, default dev@example.com), JOURNEY_HOME (temp HOME; default under os.tmpdir()).
// Needs `npm run build` first and the docker compose stack up. Touches only the temp HOME, never ~/.conductor.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { McpClient, writeTempHome } from './mcp-stdio-client.mjs'

const BACKEND = process.env.BACKEND ?? 'http://localhost:8090'
const EMAIL = process.env.JOURNEY_EMAIL ?? 'dev@example.com'
const JSON_HEADERS = { 'Content-Type': 'application/json' }

async function api(method, url, token, body) {
  const res = await fetch(`${BACKEND}${url}`, {
    method, headers: { ...JSON_HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`)
  return res.json()
}

/** The temp HOME must sit under a temp root, never at or above the real home, so a real ~/.conductor is never overwritten. */
function assertTempHome(home) {
  const resolved = path.resolve(home)
  const real = (p) => { try { return realpathSync(p) } catch { return path.resolve(p) } }
  const roots = [os.tmpdir(), '/private/tmp', '/tmp'].flatMap((r) => [path.resolve(r), real(r)])
  const homedirs = [os.homedir(), real(os.homedir())]
  const candidates = [resolved, real(resolved)]
  const underTemp = candidates.every((c) => roots.some((r) => c !== r && c.startsWith(r + path.sep)))
  if (!underTemp || candidates.some((c) => homedirs.includes(c))) {
    throw new Error(`Refusing to run: JOURNEY_HOME (${home}) must be a directory under a temp root (${os.tmpdir()} or /private/tmp), never the real home.`)
  }
}

async function bootstrap(label) {
  const home = process.env.JOURNEY_HOME ?? mkdtempSync(path.join(os.tmpdir(), 'home-journeys-'))
  assertTempHome(home)
  const { accessToken } = await api('POST', '/api/v1/auth/local', null, { email: EMAIL, password: 'conductor' })
  const project = await api('POST', '/api/v1/projects', accessToken, { name: `${label} ${Date.now()}`, description: 'COND-138 journey' })
  const issue = await api('POST', `/api/v2/projects/${project.id}/work-items`, accessToken, { workflow: 'ENGINEERING', type: 'PRD', title: `${label} PRD` })
  const key = await api('POST', '/api/v1/api-keys', accessToken, { label: `journey ${Date.now()}` })
  writeTempHome(home, { apiUrl: BACKEND, apiKey: key.key, projectId: project.id, projectName: project.name })
  const mcp = new McpClient(home)
  await mcp.init()
  /** Stops the MCP server and deletes the API key this run created. */
  const cleanup = async () => {
    mcp.close()
    await fetch(`${BACKEND}/api/v1/api-keys/${key.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } })
  }
  return { project, issue, mcp, home, cleanup }
}

const V1 = '# Plan\n\n## Goals\n\nShip onboarding in five minutes.\n\n## Metrics\n\nRetention matters.\n'
const V2 = V1.replace('five minutes', 'three minutes')
const V3 = V2.replace('Retention matters.', 'Retention and activation matter.')

/** Saves V1..V3 of prd.md through MCP; returns the final contentHash. */
async function saveThree(mcp, issueId) {
  const w1 = await mcp.call('write_document', { issueId, filename: 'prd.md', content: V1 })
  assert.ok(!w1.isError, w1.text)
  const w2 = await mcp.call('write_document', { issueId, filename: 'prd.md', content: V2, baseContentHash: w1.json.contentHash })
  assert.ok(!w2.isError, w2.text)
  const w3 = await mcp.call('write_document', { issueId, filename: 'prd.md', content: V3, baseContentHash: w2.json.contentHash })
  assert.ok(!w3.isError, w3.text)
  return w3.json.contentHash
}

async function tp201() {
  const { issue, mcp, cleanup } = await bootstrap('TP-201')
  const issueId = issue.id
  const filename = 'prd.md'
  try {
    const hash3 = await saveThree(mcp, issueId)

    const list = await mcp.call('list_document_versions', { issueId, filename })
    assert.ok(!list.isError, list.text)
    const numbers = list.json.versions.map((v) => v.number)
    assert.deepEqual(numbers, [3, 2, 1], 'lists three versions, newest first')

    const cmp = await mcp.call('compare_document_versions', { issueId, filename, from: 1, to: 3 })
    assert.ok(!cmp.isError, cmp.text)
    assert.ok(cmp.json.added > 0 && cmp.json.removed > 0, `diff has changes: ${cmp.text}`)
    assert.match(cmp.text, /three minutes/)
    assert.match(cmp.text, /activation/)

    // Someone else edits meanwhile: the agent's hash goes stale.
    const other = await mcp.call('write_document', { issueId, filename, content: V3 + '\nExtra line by someone else.\n', baseContentHash: hash3 })
    assert.ok(!other.isError, other.text)

    const stale = await mcp.call('restore_document_version', { issueId, filename, version: 1, baseContentHash: hash3 })
    assert.equal(stale.isError, true, 'stale hash is refused')
    assert.match(stale.text, /changed since you read it/)
    assert.match(stale.text, new RegExp(other.json.contentHash), '409 names the current hash')

    const read = await mcp.call('read_document', { issueId, filename })
    assert.ok(!read.isError, read.text)
    const current = read.json?.contentHash ?? other.json.contentHash
    assert.equal(current, other.json.contentHash, 're-read returns the hash the 409 named')

    const restored = await mcp.call('restore_document_version', { issueId, filename, version: 1, baseContentHash: current })
    assert.ok(!restored.isError, restored.text)
    assert.equal(restored.json.restoredFrom, 1)
    assert.equal(restored.json.newVersion, 5, 'restore creates version 5 (v4 was the other edit)')

    const after = await mcp.call('read_document', { issueId, filename })
    assert.ok((after.json?.content ?? after.text).includes('five minutes'), 'current document is version 1 again')

    const named = await mcp.call('name_document_version', { issueId, filename, version: 1, name: 'First draft' })
    assert.ok(!named.isError, named.text)
    const namedList = await mcp.call('list_document_versions', { issueId, filename, named: true })
    assert.deepEqual(namedList.json.versions.map((v) => v.number), [1])
    console.log('TP-201 PASS')
    console.log(JSON.stringify({ versions: numbers, staleError: stale.text.slice(0, 160), restore: restored.json.newVersion }))
  } finally {
    await cleanup()
  }
}

async function seed(outFile) {
  const { project, issue, mcp, cleanup } = await bootstrap('TP-200')
  try {
    await saveThree(mcp, issue.id)
    writeFileSync(outFile, JSON.stringify({ projectId: project.id, issueId: issue.id, displayId: issue.displayId }))
    console.log(`seeded ${outFile}`)
  } finally {
    await cleanup()
  }
}

const [cmd, arg] = process.argv.slice(2)
const run = cmd === 'tp201' ? tp201() : cmd === 'seed' && arg ? seed(arg) : Promise.reject(new Error('usage: tp201 | seed <out.json>'))
run.then(() => process.exit(0), (err) => { console.error(err); process.exit(1) })

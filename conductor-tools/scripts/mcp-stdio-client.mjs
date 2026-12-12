// Minimal stdio JSON-RPC client for the BUILT Conductor MCP server (dist/index.js mcp), for end-to-end journeys.
// Not part of the published package's runtime; the journey scripts import it.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.resolve(here, '../dist/index.js')

/** A throwaway HOME whose ~/.conductor/config.json points at `apiUrl` with `apiKey`; the real HOME is never read. */
export function writeTempHome(home, { apiUrl, apiKey, projectId, projectName = 'Journey' }) {
  mkdirSync(path.join(home, '.conductor'), { recursive: true })
  writeFileSync(
    path.join(home, '.conductor', 'config.json'),
    JSON.stringify({ apiKey, projectId, projectName, email: 'dev@example.com', apiUrl }, null, 2),
  )
}

export class McpClient {
  constructor(home) {
    this.child = spawn('node', [ENTRY, 'mcp'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CONDUCTOR_PROJECT_ID: undefined },
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: home,
    })
    this.nextId = 1
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.child.stderr.on('data', (d) => { this.stderr += d })
    this.child.stdout.on('data', (d) => {
      this.buffer += d
      let nl
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim()
        this.buffer = this.buffer.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        const waiter = msg.id !== undefined && this.pending.get(msg.id)
        if (waiter) { this.pending.delete(msg.id); waiter(msg) }
      }
    })
  }

  request(method, params) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP ${method} timed out. stderr: ${this.stderr}`)), 30_000)
      this.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async init() {
    const res = await this.request('initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'journey', version: '0' },
    })
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    return res
  }

  /** Calls a tool; returns { isError, text, json } (json is the parsed text when it is JSON, else null). */
  async call(name, args) {
    const msg = await this.request('tools/call', { name, arguments: args })
    if (msg.error) return { isError: true, text: msg.error.message, json: null }
    const text = (msg.result.content ?? []).map((c) => c.text ?? '').join('\n')
    let json = null
    try { json = JSON.parse(text) } catch { /* plain text */ }
    return { isError: msg.result.isError === true, text, json }
  }

  close() { this.child.kill() }
}

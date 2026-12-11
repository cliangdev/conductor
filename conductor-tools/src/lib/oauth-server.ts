import * as http from 'http'
import * as net from 'net'
import { timingSafeEqual } from 'crypto'
import type { Ora } from 'ora'

const PORT_MIN = 3131
const PORT_MAX = 3199
const DEFAULT_TIMEOUT_MS = 120_000
const LOOPBACK = '127.0.0.1'

const OLD_WEB_APP_MESSAGE =
  'Your Conductor web app is older than this CLI; try again in a few minutes.'

function stateMatches(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

export interface OAuthCallbackPayload {
  apiKey: string
  projectId: string
  projectName: string
  email: string
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, LOOPBACK)
  })
}

export async function findAvailablePort(): Promise<number> {
  for (let port = PORT_MIN; port <= PORT_MAX; port++) {
    const available = await isPortAvailable(port)
    if (available) return port
  }
  throw new Error(`No available port found in range ${PORT_MIN}-${PORT_MAX}`)
}

export async function waitForOAuthCallback(
  port: number,
  spinner: Ora,
  state: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<OAuthCallbackPayload> {
  return new Promise((resolve, reject) => {
    let settled = false
    const server = http.createServer((req, res) => {
      if (settled) {
        res.writeHead(410, { Connection: 'close' })
        res.end('Already used')
        return
      }
      const url = new URL(req.url ?? '/', `http://${LOOPBACK}:${port}`)
      if (url.pathname !== '/oauth/callback') {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405)
        res.end('Method not allowed')
        return
      }

      // Bad or missing state is ignored (not fatal) so a stray request can't abort a real login.
      const receivedState = url.searchParams.get('state')
      if (!receivedState) {
        res.writeHead(400)
        res.end(OLD_WEB_APP_MESSAGE)
        return
      }
      if (!stateMatches(state, receivedState)) {
        res.writeHead(403)
        res.end('Invalid state')
        return
      }

      const apiKey = url.searchParams.get('apiKey')
      const projectId = url.searchParams.get('projectId')
      const projectName = url.searchParams.get('projectName')
      const email = url.searchParams.get('email')

      if (!apiKey || !projectId || !projectName || !email) {
        settled = true
        res.writeHead(400, { Connection: 'close' })
        res.end('Missing required parameters')
        cleanup()
        reject(new Error('OAuth callback missing required parameters'))
        return
      }

      settled = true
      res.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' })
      res.end(
        '<html><body><h1>Authentication successful!</h1><p>You can close this tab and return to the terminal.</p></body></html>'
      )

      cleanup()
      resolve({ apiKey, projectId, projectName, email })
    })

    server.listen(port, LOOPBACK)

    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Authentication timed out after 120 seconds'))
    }, timeoutMs)

    const sigintHandler = () => {
      cleanup()
      spinner.fail('Cancelled')
      process.exit(1)
    }

    process.on('SIGINT', sigintHandler)

    function cleanup() {
      clearTimeout(timeout)
      process.off('SIGINT', sigintHandler)
      server.close()
    }
  })
}

/**
 * The live-stack journeys create users, Workspaces and documents, and some delete them. Preview deploys share the
 * production database, so they must only ever talk to a stack on this machine. There is deliberately no override.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** True when `value` is an http(s) URL whose parsed host is this machine (never judged by matching the text). */
export function isLocalUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && LOCAL_HOSTS.has(url.hostname)
}

/** Throws, naming the setting, unless `value` points at this machine. */
export function assertLocalUrl(name: string, value: string): string {
  if (!isLocalUrl(value)) {
    throw new Error(
      `${name}=${JSON.stringify(value)} is not a local address. These journeys create and change data, so they only run `
      + 'against localhost, 127.0.0.1 or ::1 (for example the docker compose stack). There is no override.',
    )
  }
  return value
}

/**
 * A small line diff for the version-compare tool, with a hard work budget so two unrelated 2 MB documents can
 * never stall the MCP server. Common leading and trailing lines are trimmed first; the rest is diffed with
 * Myers' algorithm, capped at {@link MAX_EDIT_DISTANCE} edits. Past the cap the pair is reported as too
 * different to diff rather than approximated.
 *
 * shortcut: no jsdiff dependency and no patience/histogram heuristics, so a diff can be longer than the
 * smallest possible one only in the sense of Myers' own ties. Upgrade to jsdiff if the cap below is hit by
 * documents people really compare.
 */
export const MAX_EDIT_DISTANCE = 3_000
export const CONTEXT_LINES = 3

export type DiffOp = { kind: ' ' | '+' | '-'; line: string }

export type LineDiff =
  | { tooDifferent: false; ops: DiffOp[]; added: number; removed: number }
  | { tooDifferent: true; fromLines: number; toLines: number }

/** Lines as stored: split on LF, a trailing newline adds no line, an empty text has none. */
export function toLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Myers over integer-coded lines; returns the edit script as ops over `a` and `b`, or null past the cap. */
function myers(a: number[], b: number[]): Array<'=' | '+' | '-'> | null {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = max + 1
  let v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2)) // only the diagonals round d can read: O(D^2) memory in all
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) return backtrack(trace, a, b, d)
    }
  }
  return null
}

function backtrack(trace: Int32Array[], a: number[], b: number[], dEnd: number): Array<'=' | '+' | '-'> {
  const out: Array<'=' | '+' | '-'> = []
  let x = a.length
  let y = b.length
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d]! // the state before round d, i.e. after round d - 1, from diagonal -d-1
    const at = (diagonal: number) => v[diagonal + d + 1]!
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const prevK = down ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { out.push('='); x--; y-- }
    out.push(down ? '+' : '-')
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) { out.push('='); x--; y-- }
  return out.reverse()
}

export function diffLines(from: string[], to: string[]): LineDiff {
  let start = 0
  while (start < from.length && start < to.length && from[start] === to[start]) start++
  let endFrom = from.length
  let endTo = to.length
  while (endFrom > start && endTo > start && from[endFrom - 1] === to[endTo - 1]) { endFrom--; endTo-- }

  const midFrom = from.slice(start, endFrom)
  const midTo = to.slice(start, endTo)
  const codes = new Map<string, number>()
  const code = (s: string) => {
    let c = codes.get(s)
    if (c === undefined) { c = codes.size; codes.set(s, c) }
    return c
  }
  const script = myers(midFrom.map(code), midTo.map(code))
  if (script === null) return { tooDifferent: true, fromLines: from.length, toLines: to.length }

  const ops: DiffOp[] = []
  for (let i = 0; i < start; i++) ops.push({ kind: ' ', line: from[i]! })
  let i = 0
  let j = 0
  let added = 0
  let removed = 0
  for (const step of script) {
    if (step === '=') { ops.push({ kind: ' ', line: midFrom[i]! }); i++; j++ }
    else if (step === '-') { ops.push({ kind: '-', line: midFrom[i]! }); i++; removed++ }
    else { ops.push({ kind: '+', line: midTo[j]! }); j++; added++ }
  }
  for (let t = endFrom; t < from.length; t++) ops.push({ kind: ' ', line: from[t]! })
  return { tooDifferent: false, ops, added, removed }
}

/** Unified-diff text (hunks with {@link CONTEXT_LINES} lines of context); empty when nothing changed. */
export function unifiedText(ops: DiffOp[], fromLabel: string, toLabel: string): string {
  const changed = ops.flatMap((op, idx) => (op.kind === ' ' ? [] : [idx]))
  if (changed.length === 0) return ''
  const hunks: Array<[number, number]> = []
  for (const idx of changed) {
    const lo = Math.max(0, idx - CONTEXT_LINES)
    const hi = Math.min(ops.length - 1, idx + CONTEXT_LINES)
    const last = hunks[hunks.length - 1]
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
    else hunks.push([lo, hi])
  }
  // Line numbers before each op, so a hunk header is a lookup.
  const fromAt: number[] = []
  const toAt: number[] = []
  let f = 1
  let t = 1
  for (const op of ops) {
    fromAt.push(f)
    toAt.push(t)
    if (op.kind !== '+') f++
    if (op.kind !== '-') t++
  }
  const out = [`--- ${fromLabel}`, `+++ ${toLabel}`]
  for (const [lo, hi] of hunks) {
    const body = ops.slice(lo, hi + 1)
    const fromCount = body.filter(o => o.kind !== '+').length
    const toCount = body.filter(o => o.kind !== '-').length
    out.push(`@@ -${fromCount === 0 ? fromAt[lo]! - 1 : fromAt[lo]!},${fromCount} +${toCount === 0 ? toAt[lo]! - 1 : toAt[lo]!},${toCount} @@`)
    for (const op of body) out.push(op.kind + op.line)
  }
  return out.join('\n') + '\n'
}

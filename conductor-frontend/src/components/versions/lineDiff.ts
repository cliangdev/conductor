export interface LineDiffCount {
  added: number
  removed: number
}

function lines(text: string): string[] {
  if (text === '') return []
  const parts = text.split('\n')
  if (parts[parts.length - 1] === '') parts.pop()
  return parts
}

/**
 * Counts the lines added and removed going from `before` to `after`: the size of a shortest edit script
 * (Myers, O(ND)), after trimming the lines both sides share at the start and end. Counted here rather than read
 * from Monaco's diff so the header is exact, deterministic and testable without an editor; Monaco draws the
 * same change from its own diff.
 */
export function countLineChanges(before: string, after: string): LineDiffCount {
  const a = lines(before)
  const b = lines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const x = a.slice(start, endA)
  const y = b.slice(start, endB)
  const n = x.length
  const m = y.length
  if (n === 0 || m === 0) return { added: m, removed: n }

  const max = n + m
  const offset = max
  const v = new Int32Array(2 * max + 2)
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let px = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        ? v[offset + k + 1]!
        : v[offset + k - 1]! + 1
      let py = px - k
      while (px < n && py < m && x[px] === y[py]) { px++; py++ }
      v[offset + k] = px
      if (px >= n && py >= m) {
        // d edits, each one line added or removed: removed - added = n - m.
        const removed = (d + n - m) / 2
        return { added: d - removed, removed }
      }
    }
  }
  return { added: m, removed: n }
}

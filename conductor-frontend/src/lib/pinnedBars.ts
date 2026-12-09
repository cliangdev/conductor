// Bars pinned to the bottom of the viewport on phones (the Post's verdict pair, the sticky ReviewBar)
// publish their height on <html>. Each publisher owns one keyed entry, so one unmounting never
// removes a value another still needs.
//   --review-bar-h : tallest pinned bar of any kind; overlays (date picker) keep clear of it.
//   --fixed-bar-h  : tallest bar taken out of flow (position: fixed); only page content needs bottom
//                    padding for these, a sticky bar in normal flow already takes its own space.

const bars = new Map<symbol, { height: number; fixed: boolean }>()

function apply() {
  const root = document.documentElement
  const all = [...bars.values()]
  const set = (name: string, values: number[]) => {
    const max = Math.max(0, ...values)
    if (values.length === 0) root.style.removeProperty(name)
    else root.style.setProperty(name, `${max}px`)
  }
  set('--review-bar-h', all.map((b) => b.height))
  set('--fixed-bar-h', all.filter((b) => b.fixed).map((b) => b.height))
}

export interface PinnedBarHandle {
  update(height: number): void
  release(): void
}

export function registerPinnedBar(opts: { fixed: boolean }): PinnedBarHandle {
  const id = Symbol('pinned-bar')
  bars.set(id, { height: 0, fixed: opts.fixed })
  apply()
  return {
    update(height) {
      if (!bars.has(id)) return
      bars.set(id, { height, fixed: opts.fixed })
      apply()
    },
    release() {
      bars.delete(id)
      apply()
    },
  }
}

'use client'

// Who watched, on a published destination: age bands, the gender split and the top countries, as the
// platform reports them in aggregate (never individual viewers). Closed by default; renders nothing
// when the platform gave no audience data.

import { useId, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { humanizeId } from '@/lib/workflows'
import { PLATFORM_LABELS } from './publishState'
import { timeAgo } from '@/lib/format'
import { compactCount, type PostAudience } from './DestinationMetrics'

const GENDER_LABELS: Record<string, string> = { female: 'Female', male: 'Male', user_specified: 'Other' }
const GENDER_ORDER = ['female', 'male', 'user_specified']
const MAX_COUNTRIES = 5

/** "age18-24" → "18–24", "age65-" → "65+". */
export function ageLabel(group: string): string {
  const m = /^age(\d+)-(\d*)$/.exec(group)
  if (!m) return group
  return m[2] ? `${m[1]}–${m[2]}` : `${m[1]}+`
}

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

function pctText(n: number): string {
  return `${Math.round(n)}%`
}

/**
 * The audience with its empty rows dropped (0% bands, 0-view countries), or null when nothing is left.
 * Snapshots stored before the connector dropped them still carry "United States · 0 views" rows.
 */
export function visibleAudience(audience: PostAudience | null | undefined): PostAudience | null {
  if (!audience) return null
  const ageGender = (audience.ageGender ?? []).filter((r) => typeof r.pct === 'number' && r.pct > 0)
  const countries = (audience.countries ?? []).filter((c) => typeof c.views === 'number' && c.views > 0)
  if (ageGender.length === 0 && countries.length === 0) return null
  return { ...audience, ageGender, countries }
}

export function DestinationAudience({ audience: raw, platform }: { audience: PostAudience | null | undefined; platform?: string }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const audience = visibleAudience(raw)
  const rows = audience?.ageGender ?? []
  const countries = (audience?.countries ?? []).slice(0, MAX_COUNTRIES)
  if (!audience || (rows.length === 0 && countries.length === 0)) return null

  const bands = new Map<string, number>()
  const genders = new Map<string, number>()
  for (const r of rows) {
    bands.set(r.ageGroup, (bands.get(r.ageGroup) ?? 0) + r.pct)
    genders.set(r.gender, (genders.get(r.gender) ?? 0) + r.pct)
  }
  const bandRows = [...bands.entries()].sort(([a], [b]) => parseInt(a.replace('age', ''), 10) - parseInt(b.replace('age', ''), 10))
  const maxBand = Math.max(...bandRows.map(([, v]) => v), 1)
  const genderLine = [...genders.entries()]
    .sort(([a], [b]) => GENDER_ORDER.indexOf(a) - GENDER_ORDER.indexOf(b))
    .map(([g, v]) => `${GENDER_LABELS[g] ?? humanizeId(g)} ${pctText(v)}`)
    .join(' · ')

  return (
    <div data-testid="destination-audience">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
        Audience
      </button>
      {open && (
        <div id={panelId} className="mt-2 space-y-3 text-xs">
          {bandRows.length > 0 && (
            <ul className="space-y-1" aria-label="Viewers by age">
              {bandRows.map(([group, pct]) => (
                <li key={group} className="flex items-center gap-2">
                  <span className="w-12 shrink-0 tabular-nums text-muted-foreground">{ageLabel(group)}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                    <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max((pct / maxBand) * 100, 2)}%` }} />
                  </span>
                  <span className="w-9 shrink-0 text-right tabular-nums text-foreground">{pctText(pct)}</span>
                </li>
              ))}
            </ul>
          )}
          {genderLine && <p className="tabular-nums text-foreground">{genderLine}</p>}
          {countries.length > 0 && (
            <ul className="space-y-0.5" aria-label="Top countries">
              {countries.map((c) => (
                <li key={c.country} className="flex items-center justify-between gap-3">
                  <span className="text-foreground">{countryName(c.country)}</span>
                  <span className="tabular-nums text-muted-foreground">{compactCount(c.views)} views</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">
            Lifetime · {platform ? `${(PLATFORM_LABELS as Record<string, string>)[platform] ?? humanizeId(platform)} Analytics` : 'Platform analytics'} · updated {timeAgo(audience.observedAt)}
          </p>
        </div>
      )}
    </div>
  )
}

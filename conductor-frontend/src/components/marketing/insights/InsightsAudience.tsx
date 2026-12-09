// "Who's watching" — top countries, a view-weighted age split and a gender split, from the platform's
// own aggregate audience read (YouTube today). Each part shows only when it has data.

import { compactCount } from '@/components/marketing/destinations/DestinationMetrics'
import { ageLabel, countryName } from '@/components/marketing/destinations/DestinationAudience'
import { PLATFORM_LABELS } from '@/components/marketing/destinations/publishState'
import { humanizeId } from '@/lib/workflows'
import type { InsightsAudience } from './types'

const GENDER_LABELS: Record<string, string> = { female: 'Female', male: 'Male', user_specified: 'Other' }
const MAX_COUNTRIES = 5

function pctText(n: number): string {
  return `${Math.round(n)}%`
}

export function InsightsAudienceSection({ audience }: { audience: InsightsAudience | null | undefined }) {
  if (!audience) return null
  const countries = audience.countries.filter((c) => c.views > 0).slice(0, MAX_COUNTRIES)
  const bands = audience.ageBands.filter((b) => b.pct > 0)
  const genders = audience.genders.filter((g) => g.pct > 0)
  if (countries.length === 0 && bands.length === 0 && genders.length === 0) return null
  const maxBand = Math.max(...bands.map((b) => b.pct), 1)
  const platforms = audience.platforms.map((p) => (PLATFORM_LABELS as Record<string, string>)[p] ?? humanizeId(p)).join(', ')
  const posts = audience.postsWithAudience

  return (
    <div data-testid="insights-audience">
      <h3 className="mb-3 text-sm font-semibold text-foreground">Who&apos;s watching</h3>
      <div className="grid gap-6 sm:grid-cols-2">
        {countries.length > 0 && (
          <div>
            <h4 className="mb-2 text-xs font-medium text-muted-foreground">Top countries</h4>
            <ul className="space-y-1 text-sm" aria-label="Top countries">
              {countries.map((c) => (
                <li key={c.country} className="flex items-center justify-between gap-3">
                  <span className="text-foreground">{countryName(c.country)}</span>
                  <span className="tabular-nums text-muted-foreground">{compactCount(c.views)} views</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {(bands.length > 0 || genders.length > 0) && (
          <div className="space-y-4">
            {bands.length > 0 && (
              <div>
                <h4 className="mb-2 text-xs font-medium text-muted-foreground">Age</h4>
                <ul className="space-y-1 text-xs" aria-label="Viewers by age">
                  {bands.map((b) => (
                    <li key={b.ageGroup} className="flex items-center gap-2">
                      <span className="w-12 shrink-0 tabular-nums text-muted-foreground">{ageLabel(b.ageGroup)}</span>
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                        <span
                          className="block h-full rounded-full bg-primary"
                          style={{ width: `${Math.max((b.pct / maxBand) * 100, 2)}%` }}
                        />
                      </span>
                      <span className="w-9 shrink-0 text-right tabular-nums text-foreground">{pctText(b.pct)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {genders.length > 0 && (
              <div>
                <h4 className="mb-1 text-xs font-medium text-muted-foreground">Gender</h4>
                <p className="text-sm tabular-nums text-foreground">
                  {genders.map((g) => `${GENDER_LABELS[g.gender] ?? humanizeId(g.gender)} ${pctText(g.pct)}`).join(' · ')}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        {platforms} only · {posts} post{posts === 1 ? '' : 's'} · lifetime views per post. Instagram audience is on
        Marketing → Social once the account has 100 followers.
      </p>
    </div>
  )
}

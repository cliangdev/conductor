import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { InsightsAudienceSection } from './InsightsAudience'
import type { InsightsAudience } from './types'

const full: InsightsAudience = {
  countries: [
    { country: 'US', views: 1200 },
    { country: 'GB', views: 300 },
  ],
  ageBands: [
    { ageGroup: 'age18-24', pct: 25 },
    { ageGroup: 'age65-', pct: 75 },
  ],
  genders: [
    { gender: 'female', pct: 60 },
    { gender: 'male', pct: 40 },
  ],
  postsWithAudience: 3,
  platforms: ['youtube'],
}

describe('InsightsAudienceSection', () => {
  it('renders countries, age bands, gender split and the footnote', () => {
    render(<InsightsAudienceSection audience={full} />)
    expect(screen.getByText("Who's watching")).toBeInTheDocument()
    expect(screen.getByText('United States')).toBeInTheDocument()
    expect(screen.getByText('1.2K views')).toBeInTheDocument()
    expect(screen.getByText('18–24')).toBeInTheDocument()
    expect(screen.getByText('65+')).toBeInTheDocument()
    expect(screen.getByText('Female 60% · Male 40%')).toBeInTheDocument()
    expect(screen.getByText(/YouTube only · 3 posts · lifetime views per post/)).toBeInTheDocument()
  })

  it('hides age and gender when there are none', () => {
    render(<InsightsAudienceSection audience={{ ...full, ageBands: [], genders: [], postsWithAudience: 1 }} />)
    expect(screen.getByText('United States')).toBeInTheDocument()
    expect(screen.queryByText('Age')).not.toBeInTheDocument()
    expect(screen.queryByText('Gender')).not.toBeInTheDocument()
    expect(screen.getByText(/1 post ·/)).toBeInTheDocument()
  })

  it('renders nothing when audience is null', () => {
    const { container } = render(<InsightsAudienceSection audience={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})

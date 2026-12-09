import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { DestinationAudience, ageLabel, visibleAudience } from './DestinationAudience'
import type { PostAudience } from './DestinationMetrics'

const audience: PostAudience = {
  observedAt: new Date().toISOString(),
  ageGender: [
    { ageGroup: 'age18-24', gender: 'female', pct: 30 },
    { ageGroup: 'age18-24', gender: 'male', pct: 20 },
    { ageGroup: 'age25-34', gender: 'female', pct: 24 },
    { ageGroup: 'age25-34', gender: 'male', pct: 24 },
    { ageGroup: 'age65-', gender: 'user_specified', pct: 2 },
  ],
  countries: [
    { country: 'US', views: 1200 },
    { country: 'GB', views: 300 },
  ],
}

describe('DestinationAudience', () => {
  it('renders nothing when every country has 0 views (stored before the connector dropped them)', () => {
    const zero = { ...audience, ageGender: [], countries: [{ country: 'US', views: 0 }] }
    expect(visibleAudience(zero)).toBeNull()
    const { container } = render(<DestinationAudience audience={zero} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('drops 0-view countries and keeps the rest', () => {
    const mixed = { ...audience, ageGender: [], countries: [{ country: 'US', views: 374 }, { country: 'FR', views: 0 }] }
    render(<DestinationAudience audience={mixed} />)
    fireEvent.click(screen.getByRole('button', { name: /Audience/ }))
    expect(screen.getByText('United States')).toBeInTheDocument()
    expect(screen.queryByText('France')).toBeNull()
  })

  it('renders nothing without audience data', () => {
    const { container } = render(<DestinationAudience audience={null} />)
    expect(container).toBeEmptyDOMElement()
    const { container: c2 } = render(<DestinationAudience audience={{ ...audience, ageGender: [], countries: [] }} />)
    expect(c2).toBeEmptyDOMElement()
  })

  it('is closed by default, then shows bands, the gender split and country names', () => {
    render(<DestinationAudience audience={audience} platform="youtube" />)
    const toggle = screen.getByRole('button', { name: /audience/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('18–24')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('18–24')).toBeInTheDocument()
    expect(screen.getByText('65+')).toBeInTheDocument()
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('Female 54% · Male 44% · Other 2%')).toBeInTheDocument()
    expect(screen.getByText('United States')).toBeInTheDocument()
    expect(screen.getByText('United Kingdom')).toBeInTheDocument()
    expect(screen.getByText(/Lifetime · YouTube Analytics · updated/)).toBeInTheDocument()
  })
})

describe('ageLabel', () => {
  it('formats bands', () => {
    expect(ageLabel('age13-17')).toBe('13–17')
    expect(ageLabel('age65-')).toBe('65+')
  })
})

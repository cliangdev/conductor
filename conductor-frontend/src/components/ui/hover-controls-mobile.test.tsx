import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import { RowActionsMenu } from './RowActionsMenu'
import { CopyableId } from './copyable-id'

const src = (p: string) => readFileSync(join(process.cwd(), 'src', p), 'utf8')

describe('hover-revealed controls are reachable by tap below md (AC-P0-2.4)', () => {
  it('RowActionsMenu trigger is always visible with a 44px target on phones', () => {
    render(<RowActionsMenu onEdit={() => {}} />)
    const cls = screen.getByLabelText('More actions').className
    expect(cls).not.toMatch(/opacity-0/)
    expect(cls).toContain('max-md:min-h-11')
    expect(cls).toContain('max-md:min-w-11')
  })

  it('CopyableId has a 44px target on phones', () => {
    render(<CopyableId id="abcdef123456" />)
    const cls = screen.getByRole('button').className
    expect(cls).toContain('max-md:min-h-11')
  })

  const hoverOnly = [
    'app/app/projects/[projectId]/settings/cli/page.tsx',
    'components/api-keys/ApiKeySection.tsx',
    'components/workitems/MediaUploadPanel.tsx',
    'components/marketing/compose/ComposePostPage.tsx',
    'components/marketing/creatives/RendersPanel.tsx',
    'components/markdown/MermaidDiagram.tsx',
  ]
  it.each(hoverOnly)('%s hides on hover only from md up', (file) => {
    const s = src(file)
    expect(s).not.toMatch(/(?<![:\w-])opacity-0/)
    expect(s).not.toMatch(/(?<!md:)group-hover:opacity-100/)
    expect(s).toContain('md:opacity-0')
    expect(s).toContain('md:group-hover:opacity-100')
  })

  it.each([
    'components/api-keys/ApiKeySection.tsx',
    'app/app/projects/[projectId]/settings/cli/page.tsx',
  ])('%s copy button has a 44px phone target and focus reveal', (file) => {
    const s = src(file)
    expect(s).toContain('max-md:min-h-11')
    expect(s).toContain('focus-visible:opacity-100')
  })

  it.each([
    'components/workitems/MediaUploadPanel.tsx',
    'components/marketing/compose/ComposePostPage.tsx',
  ])('%s remove buttons extend the hit area to 44px on phones', (file) => {
    expect(src(file)).toContain('max-md:before:-inset-3')
  })

  it.each(['components/workitems/WorkItemBoardView.tsx', 'components/workitems/WorkItemGridView.tsx'])(
    '%s select checkbox is visible and enlarged on phones',
    (file) => {
      const s = src(file)
      expect(s).toContain('max-md:opacity-100')
      expect(s).toContain('max-md:before:-inset-3')
      expect(s).toContain('group-hover:opacity-100')
    },
  )
})

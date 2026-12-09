import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Config } from '../mcp/config.js'

vi.mock('../mcp/api.js', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  putBytes: vi.fn(),
  isClientError: (err: unknown) => err instanceof Error && /API error 4\d\d\b/.test(err.message),
}))
vi.mock('../mcp/queue.js', () => ({ queueChange: vi.fn(() => 1) }))
vi.mock('../mcp/files.js', () => ({
  writeIssueFile: vi.fn(),
  readIssueFile: vi.fn(() => null),
  resolveLocalPath: vi.fn(() => '/tmp/proj'),
}))
vi.mock('node:fs/promises', () => ({ readFile: vi.fn(async () => Buffer.from('bytes')), mkdtemp: vi.fn(), writeFile: vi.fn(), rm: vi.fn() }))
vi.mock('../lib/mp4-probe.js', () => ({
  probeVideo: vi.fn(async () => ({ width: 1080, height: 1920, durationSeconds: 12.5 })),
}))

import { mkdtemp } from 'node:fs/promises'
import { apiGet, apiPost, apiPatch, apiPut } from '../mcp/api.js'
import { createPost, getPostStatus, submitPost, assignReviewers, listPosts, submitReview, nextSlot, getPostAnalytics, listTopPosts } from '../mcp/tools/posts.js'

const config: Config = {
  apiKey: 'k',
  projectId: 'proj-1',
  projectName: 'P',
  email: 'e@x.test',
  apiUrl: 'https://api.test',
  localPath: '/tmp/proj',
}

const mocked = <T>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>

const ACCOUNTS = [
  { platform: 'instagram', connectionId: 'c-ig', label: '@acme', lane: 'APP_MANAGED', optionKeys: [] },
  { platform: 'facebook', connectionId: 'c-fb', label: 'Acme Page', lane: 'NATIVE', optionKeys: [] },
  { platform: 'tiktok', connectionId: 'c-tt', label: 'Acme Creator', lane: 'APP_MANAGED', optionKeys: ['privacyLevel'] },
  { platform: 'instagram', connectionId: null, label: 'Instagram (manual)', lane: 'MANUAL', optionKeys: [] },
  { platform: 'tiktok', connectionId: null, label: 'TikTok (manual)', lane: 'MANUAL', optionKeys: [] },
]

const WORKFLOWS = [
  { slug: 'ENGINEERING', kind: 'LIFECYCLE', definition: { types: ['PRD'], asset_types: ['github_pr'] } },
  { slug: 'MARKETING', kind: 'LIFECYCLE', definition: { types: ['POST'], asset_types: ['facebook_post', 'instagram_post'] } },
]

function readyPreflight(overrides: Record<string, unknown> = {}) {
  return {
    publishing: true,
    ready: true,
    blockers: [],
    warnings: [],
    nextTransition: { to: 'IN_REVIEW', label: 'Submit for review', requiresReview: false },
    consent: { required: false, verdict: 'NOT_REQUIRED' },
    review: { gated: true, assignedReviewers: 0, satisfied: false, reviewerRole: 'REVIEWER' },
    earliestFireTime: '2026-09-04T12:01:01Z',
    ...overrides,
  }
}

/** Routes every GET by path so a test reads like the server it stands in for. */
function serve(routes: Record<string, unknown | ((path: string) => unknown)>) {
  mocked(apiGet).mockImplementation(async (path: string) => {
    for (const [prefix, value] of Object.entries(routes)) {
      if (path.startsWith(prefix)) return typeof value === 'function' ? (value as (p: string) => unknown)(path) : value
    }
    throw new Error(`unexpected GET ${path}`)
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('consent in nextStep', () => {
  const route = (preflight: unknown) =>
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': preflight,
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-8', status: 'IN_REVIEW' },
    })
  const gated = { nextTransition: { to: 'APPROVED', requiresReview: true }, review: { gated: true, assignedReviewers: 1, satisfied: false } }

  it('names request_tiktok_consent when a blocked Post still needs consent', async () => {
    route(readyPreflight({ ready: false, consent: { required: true, verdict: 'MISSING' } }))
    const result = await getPostStatus({ postId: 'w1' }, config)
    expect(String(result['nextStep'])).toContain('Fix the blockers')
    expect(String(result['nextStep'])).toContain('request_tiktok_consent({postIds:["w1"]})')
  })

  it('names it while waiting for review with consent pending, but not once consent is VALID', async () => {
    route(readyPreflight({ ...gated, consent: { required: true, verdict: 'MISSING' } }))
    expect(String((await getPostStatus({ postId: 'w1' }, config))['nextStep'])).toContain('request_tiktok_consent')
    route(readyPreflight({ ...gated, consent: { required: true, verdict: 'VALID' } }))
    expect(String((await getPostStatus({ postId: 'w1' }, config))['nextStep'])).not.toContain('request_tiktok_consent')
  })
})

describe('create_post', () => {
  it('creates, uploads, targets, schedules and submits in one call, and returns the confirmation table', async () => {
    let status = 'DRAFT'
    let preflightCalls = 0
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': () => {
        preflightCalls++
        return readyPreflight(status === 'IN_REVIEW' ? { nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true }, review: { gated: true, assignedReviewers: 1, satisfied: false } } : {})
      },
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't-ig', platform: 'instagram', label: '@acme', lane: 'APP_MANAGED', state: 'PENDING' },
        { id: 't-tt', platform: 'tiktok', label: null, lane: 'MANUAL', state: 'PENDING' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [{ id: 'a1', label: 'clip.mp4', contentType: 'video/mp4' }],
      '/api/v2/projects/proj-1/work-items/w1': () => ({ id: 'w1', displayId: 'MK-7', status, scheduledFor: '2026-09-04T12:05:00.000Z', scheduleTimezone: 'Europe/Berlin' }),
      '/api/v1/projects/proj-1/members': [{ userId: 'u-rev', name: 'Rita Reviewer', email: 'rita@x.test', role: 'REVIEWER' }],
    })
    mocked(apiPost).mockImplementation(async (path: string, body: unknown) => {
      if (path.endsWith('/work-items')) return { id: 'w1', displayId: 'MK-7', status: 'DRAFT' }
      if (path.endsWith('/assets/uploads')) return { assetId: 'a1', uploadUrl: 'https://bucket/a1' }
      if (path.endsWith('/confirm')) return undefined
      if (path.endsWith('/reviewers')) return body
      throw new Error(`unexpected POST ${path}`)
    })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockImplementation(async (_path: string, body: Record<string, unknown>) => {
      if (body['status']) status = String(body['status'])
      return {}
    })

    const result = await createPost(
      {
        text: 'Launch day!\nMore below.',
        media: [{ path: '/tmp/clip.mp4' }],
        targets: [
          { platform: 'instagram', account: '@ACME', assetIds: [0] },
          { platform: 'tiktok', options: { privacyLevel: 'PUBLIC_TO_EVERYONE' } },
        ],
        timezone: 'Europe/Berlin',
        reviewers: ['rita reviewer'],
      },
      config
    )

    // The Work Item: caption is the description, title is the first line, type from the Workflow.
    expect(mocked(apiPost).mock.calls[0]![1]).toMatchObject({ workflow: 'MARKETING', type: 'POST', title: 'Launch day!', description: 'Launch day!\nMore below.' })
    // Media measured here and typed from the Workflow.
    expect(mocked(apiPost).mock.calls[1]![1]).toMatchObject({ type: 'facebook_post', width: 1080, height: 1920, durationSeconds: 12.5 })
    // Destinations resolved by label (case-insensitive) and by omission (manual), index → asset id.
    expect(mocked(apiPut).mock.calls[0]![1]).toEqual({
      targets: [
        { platform: 'instagram', connectionId: 'c-ig', captionOverride: null, assetIds: ['a1'], publishOptions: undefined },
        { platform: 'tiktok', connectionId: null, captionOverride: null, assetIds: [], publishOptions: { privacyLevel: 'PUBLIC_TO_EVERYONE' } },
      ],
    })
    // Scheduled on the five-minute mark at or after the server's earliest, in the given zone.
    expect(mocked(apiPatch).mock.calls[0]![1]).toEqual({ scheduledFor: '2026-09-04T12:05:00.000Z', scheduleTimezone: 'Europe/Berlin' })
    // Reviewer assigned by name, then submitted.
    expect(mocked(apiPost).mock.calls.some((c) => String(c[0]).endsWith('/reviewers') && (c[1] as { userId: string }).userId === 'u-rev')).toBe(true)
    expect(mocked(apiPatch).mock.calls[1]![1]).toEqual({ status: 'IN_REVIEW' })

    expect(result['postId']).toBe('w1')
    expect(result['displayId']).toBe('MK-7')
    expect(result['status']).toBe('IN_REVIEW')
    // No status declared for IN_REVIEW in the fixture Workflow, so statusLabel falls back to Title Case.
    expect(result['statusLabel']).toBe('In Review')
    expect(result['targets']).toEqual([
      { targetId: 't-ig', platform: 'instagram', account: '@acme', lane: 'APP_MANAGED', state: 'PENDING', stateLabel: 'Waiting', permalink: null, errorMessage: null },
      { targetId: 't-tt', platform: 'tiktok', account: 'manual', lane: 'MANUAL', state: 'PENDING', stateLabel: 'Waiting', permalink: null, errorMessage: null },
    ])
    expect(result['reviewers']).toEqual([{ userId: 'u-rev', name: 'Rita Reviewer' }])
    expect(String(result['nextStep'])).toContain('Waiting for a reviewer')
    expect(preflightCalls).toBeGreaterThanOrEqual(2)
  })

  it('sends the publish-on-approval flag instead of a fire time when asked, and reads it back', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({ earliestFireTime: null }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't-ig', platform: 'instagram', label: '@acme', lane: 'APP_MANAGED', state: 'PENDING' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-8', status: 'DRAFT', scheduledFor: null, scheduleTimezone: 'UTC', publishOnApproval: true },
    })
    mocked(apiPost).mockResolvedValue({ id: 'w1', displayId: 'MK-8', status: 'DRAFT' })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockResolvedValue({})

    const result = await createPost(
      { text: 'Whenever it is ready', targets: [{ platform: 'instagram', account: '@acme' }], publishOnApproval: true, timezone: 'UTC', submit: false },
      config
    )

    // No fire time is chosen here: the flag travels with the zone, and nothing is derived from the preflight.
    expect(mocked(apiPatch).mock.calls[0]![1]).toEqual({ publishOnApproval: true, scheduleTimezone: 'UTC' })
    expect(result['publishOnApproval']).toBe(true)
    expect(result['scheduledFor']).toBeNull()
  })

  it('marks a Sandbox account in the ambiguity error so two same-named accounts can be told apart', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': [
        { platform: 'tiktok', connectionId: 'c-tt', label: 'Acme Creator', lane: 'APP_MANAGED', appEnvironment: 'production' },
        { platform: 'tiktok', connectionId: 'c-tt-sbx', label: 'Acme Creator', lane: 'APP_MANAGED', appEnvironment: 'sandbox' },
      ],
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
    })
    await expect(createPost({ text: 'hi', workflow: 'MARKETING', targets: [{ platform: 'tiktok', account: 'Acme Creator' }] }, config))
      .rejects.toThrow(/"Acme Creator" \(c-tt\).*"Acme Creator" \(Sandbox\) \(c-tt-sbx\)/)
  })

  it('refuses an unknown account before creating anything, naming the ones it knows', async () => {
    serve({ '/api/v2/projects/proj-1/publish-targets': ACCOUNTS, '/api/v1/projects/proj-1/workflows': WORKFLOWS })

    await expect(createPost({ text: 'hi', targets: [{ platform: 'facebook', account: 'Nope Page' }] }, config))
      .rejects.toThrow(/No facebook account named "Nope Page".*Acme Page/)
    await expect(createPost({ text: 'hi', targets: [{ platform: 'mastodon' }] }, config))
      .rejects.toThrow(/not a platform this project can publish to/)
    expect(apiPost).not.toHaveBeenCalled()
  })

  it('leaves a Post in Draft with its blockers when the gate is not satisfied, and never transitions', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({
        ready: false,
        blockers: [{ code: 'NO_MEDIA', message: 'no uploaded media file is attached — upload at least one image or video' }],
      }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-8', status: 'DRAFT' },
    })
    mocked(apiPost).mockResolvedValue({ id: 'w1', displayId: 'MK-8', status: 'DRAFT' })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockResolvedValue({})

    const result = await createPost({ text: 'hi', targets: [{ platform: 'instagram', account: 'c-ig' }] }, config)

    expect(result['status']).toBe('DRAFT')
    expect(result['blockers']).toEqual([expect.objectContaining({ code: 'NO_MEDIA' })])
    expect(String(result['nextStep'])).toContain('Fix the blockers')
    expect(mocked(apiPatch).mock.calls.every((c) => !(c[1] as Record<string, unknown>)['status'])).toBe(true)
  })

  it('passes a per-target format through to set_publish_targets', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight(),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't-fb', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PENDING', format: 'reel' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [{ id: 'a1', label: 'clip.mp4', contentType: 'video/mp4' }],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-9', status: 'DRAFT' },
    })
    mocked(apiPost).mockImplementation(async (path: string) => {
      if (path.endsWith('/work-items')) return { id: 'w1', displayId: 'MK-9', status: 'DRAFT' }
      if (path.endsWith('/assets/uploads')) return { assetId: 'a1', uploadUrl: 'https://bucket/a1' }
      if (path.endsWith('/confirm')) return undefined
      throw new Error(`unexpected POST ${path}`)
    })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockResolvedValue({})

    await createPost(
      {
        text: 'Reel time',
        media: [{ path: '/tmp/clip.mp4' }],
        targets: [{ platform: 'facebook', account: 'Acme Page', format: 'reel' }],
        submit: false,
      },
      config
    )

    const sent = mocked(apiPut).mock.calls[0]![1] as { targets: Array<Record<string, unknown>> }
    expect(sent.targets[0]!['format']).toBe('reel')
  })

  it('resolves a story target with several media to the first, warning it did', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight(),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't-fb', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PENDING', format: 'story' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [
        { id: 'a1', label: 'one.png' },
        { id: 'a2', label: 'two.png' },
      ],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-10', status: 'DRAFT' },
    })
    let uploads = 0
    mocked(apiPost).mockImplementation(async (path: string) => {
      if (path.endsWith('/work-items')) return { id: 'w1', displayId: 'MK-10', status: 'DRAFT' }
      if (path.endsWith('/assets/uploads')) return { assetId: `a${++uploads}`, uploadUrl: 'https://bucket/a' }
      if (path.endsWith('/confirm')) return undefined
      throw new Error(`unexpected POST ${path}`)
    })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockResolvedValue({})

    const result = await createPost(
      {
        text: 'Story time',
        media: [{ path: '/tmp/one.png' }, { path: '/tmp/two.png' }],
        targets: [{ platform: 'facebook', account: 'Acme Page', format: 'story' }],
        submit: false,
      },
      config
    )

    const sent = mocked(apiPut).mock.calls[0]![1] as { targets: Array<Record<string, unknown>> }
    expect(sent.targets[0]!['assetIds']).toEqual(['a1'])
    expect((result['warnings'] as string[]).join(' ')).toContain('story defaults to one item')
  })

  it('warns that a story drops a captionOverride rather than silently sending it', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight(),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't-fb', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PENDING', format: 'story' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [{ id: 'a1', label: 'one.png' }],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-11', status: 'DRAFT' },
    })
    mocked(apiPost).mockImplementation(async (path: string) => {
      if (path.endsWith('/work-items')) return { id: 'w1', displayId: 'MK-11', status: 'DRAFT' }
      if (path.endsWith('/assets/uploads')) return { assetId: 'a1', uploadUrl: 'https://bucket/a1' }
      if (path.endsWith('/confirm')) return undefined
      throw new Error(`unexpected POST ${path}`)
    })
    mocked(apiPut).mockResolvedValue([])
    mocked(apiPatch).mockResolvedValue({})

    const result = await createPost(
      {
        text: 'Story time',
        media: [{ path: '/tmp/one.png' }],
        targets: [{ platform: 'facebook', account: 'Acme Page', format: 'story', captionOverride: 'ignored anyway' }],
        submit: false,
      },
      config
    )

    expect((result['warnings'] as string[]).join(' ')).toContain('a story has no caption')
  })

  describe('media items by library id', () => {
    function serveMedia() {
      serve({
        '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
        '/api/v1/projects/proj-1/workflows': WORKFLOWS,
        '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight(),
        '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
          { id: 't-ig', platform: 'instagram', label: '@acme', lane: 'APP_MANAGED', state: 'PENDING' },
        ],
        '/api/v2/projects/proj-1/work-items/w1/assets': [],
        '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-12', status: 'DRAFT' },
      })
      let uploads = 0
      mocked(apiPost).mockImplementation(async (path: string, body: unknown) => {
        if (path.endsWith('/work-items')) return { id: 'w1', displayId: 'MK-12', status: 'DRAFT' }
        if (path.endsWith('/assets/uploads')) return { assetId: `up${++uploads}`, uploadUrl: 'https://bucket/a' }
        if (path.endsWith('/confirm')) return undefined
        if (path.endsWith('/assets/from-media')) {
          return (body as { mediaIds: string[] }).mediaIds.map((m) => ({ id: `link-${m}`, mediaId: m, label: m }))
        }
        throw new Error(`unexpected POST ${path}`)
      })
      mocked(apiPut).mockResolvedValue([])
      mocked(apiPatch).mockResolvedValue({})
    }
    const sentIds = () =>
      ((mocked(apiPut).mock.calls[0]![1] as { targets: Array<Record<string, unknown>> }).targets[0]!['assetIds'])

    it('keeps the caller order across uploads and a run of library ids', async () => {
      serveMedia()
      mocked(mkdtemp).mockResolvedValue('/tmp/dl')
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })))
      try {
        await createPost(
          {
            text: 'Mixed',
            media: [{ path: '/tmp/a.png' }, { mediaId: 'm1' }, { mediaId: 'm2' }, { url: 'https://x.test/d.png' }],
            targets: [{ platform: 'instagram', account: '@acme', assetIds: [0, 1, 2, 3] }],
            submit: false,
          },
          config
        )
      } finally {
        vi.unstubAllGlobals()
      }
      const fromMedia = mocked(apiPost).mock.calls.filter((c) => (c[0] as string).endsWith('/assets/from-media'))
      expect(fromMedia).toHaveLength(1)
      expect(fromMedia[0]![1]).toEqual({ mediaIds: ['m1', 'm2'] })
      expect(sentIds()).toEqual(['up1', 'link-m1', 'link-m2', 'up2'])
    })

    it('splits a run at a repeated id and at 35 ids, keeping order', async () => {
      serveMedia()
      const ids = Array.from({ length: 36 }, (_, i) => `n${i}`)
      await createPost(
        {
          text: 'Long',
          media: [{ mediaId: 'a' }, { mediaId: 'b' }, { mediaId: 'a' }, ...ids.map((mediaId) => ({ mediaId }))],
          targets: [{ platform: 'instagram', account: '@acme' }],
          submit: false,
        },
        config
      )
      const batches = mocked(apiPost).mock.calls
        .filter((c) => (c[0] as string).endsWith('/assets/from-media'))
        .map((c) => (c[1] as { mediaIds: string[] }).mediaIds)
      expect(batches[0]).toEqual(['a', 'b'])
      expect(batches[1]).toHaveLength(35)
      expect(batches[1]![0]).toBe('a')
      expect(batches[2]).toEqual(['n34', 'n35'])
      expect(batches.every((b) => b.length <= 35 && new Set(b).size === b.length)).toBe(true)
      expect(batches.flat()).toEqual(['a', 'b', 'a', ...ids])
    })

    it('creates a Post from library ids alone, never touching the upload ticket', async () => {
      serveMedia()
      await createPost(
        { text: 'Library only', media: [{ mediaId: 'm1' }], targets: [{ platform: 'instagram', account: '@acme' }], submit: false },
        config
      )
      expect(mocked(apiPost).mock.calls.some((c) => (c[0] as string).endsWith('/assets/uploads'))).toBe(false)
      expect(mocked(apiPost).mock.calls.some((c) => (c[0] as string).endsWith('/assets/from-media'))).toBe(true)
    })

    it('rejects an item with both path and mediaId, or neither, before creating anything', async () => {
      serveMedia()
      const targets = [{ platform: 'instagram', account: '@acme' }]
      await expect(createPost({ text: 'x', media: [{ path: '/tmp/a.png', mediaId: 'm1' }], targets }, config)).rejects.toThrow(/media\[0\].*exactly one/)
      await expect(createPost({ text: 'x', media: [{ mediaId: 'm1' }, {}], targets }, config)).rejects.toThrow(/media\[1\].*exactly one/)
      expect(mocked(apiPost)).not.toHaveBeenCalled()
    })

    it('maps a destination assetIds selection of mediaId items to the linked asset ids', async () => {
      serveMedia()
      await createPost(
        {
          text: 'Pick',
          media: [{ mediaId: 'm1' }, { mediaId: 'm2' }, { mediaId: 'm3' }],
          targets: [{ platform: 'instagram', account: '@acme', assetIds: [2, 0] }],
          submit: false,
        },
        config
      )
      expect(sentIds()).toEqual(['link-m3', 'link-m1'])
    })
  })

  it('needs `workflow` when more than one Workflow publishes', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': [...WORKFLOWS, { slug: 'MARKETING_AUTOPILOT', kind: 'LIFECYCLE', definition: { types: ['POST'], asset_types: ['instagram_post'] } }],
    })
    await expect(createPost({ text: 'hi', targets: [{ platform: 'instagram' }] }, config))
      .rejects.toThrow(/Several Workflows publish here: MARKETING, MARKETING_AUTOPILOT/)
  })
})

describe('get_post_status / submit_post / list_posts / submit_review', () => {
  it('get_post_status reads everything live from the server', async () => {
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({ nextTransition: null }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't1', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PUBLISHED', permalink: 'https://fb/1' },
        { id: 't2', platform: 'instagram', label: '@acme', lane: 'APP_MANAGED', state: 'FAILED', errorMessage: 'token expired' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-7', status: 'FAILED', scheduledFor: '2026-09-04T12:15:00Z' },
    })

    const result = await getPostStatus({ postId: 'w1' }, config)

    expect(result['status']).toBe('FAILED')
    expect(result['statusLabel']).toBe('Failed')
    expect((result['targets'] as Array<Record<string, unknown>>)[1]).toMatchObject({ state: 'FAILED', stateLabel: 'Failed', errorMessage: 'token expired' })
    expect(String(result['nextStep'])).toContain('Scheduled')
  })

  it('get_post_status prefers a stateLabel/statusLabel the server already sends over a computed one', async () => {
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({ nextTransition: null }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't1', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PUBLISHED', stateLabel: 'Live' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-7', status: 'FAILED', statusLabel: 'Send failed' },
    })

    const result = await getPostStatus({ postId: 'w1' }, config)

    expect(result['statusLabel']).toBe('Send failed')
    expect((result['targets'] as Array<Record<string, unknown>>)[0]).toMatchObject({ stateLabel: 'Live' })
  })

  it('get_post_status shows format only when it is not feed', async () => {
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({ nextTransition: null }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't1', platform: 'facebook', label: 'Acme Page', lane: 'NATIVE', state: 'PENDING', format: 'feed' },
        { id: 't2', platform: 'instagram', label: '@acme', lane: 'APP_MANAGED', state: 'PENDING', format: 'story' },
      ],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', displayId: 'MK-7', status: 'SCHEDULED' },
    })

    const result = await getPostStatus({ postId: 'w1' }, config)
    const targets = result['targets'] as Array<Record<string, unknown>>

    expect(targets[0]!['format']).toBeUndefined()
    expect(targets[1]!['format']).toBe('story')
  })

  it('submit_post assigns reviewers and takes the move the gate names', async () => {
    let status = 'DRAFT'
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': () => readyPreflight(status === 'IN_REVIEW' ? { nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true } } : {}),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': () => ({ id: 'w1', status }),
      '/api/v1/projects/proj-1/members': [
        { userId: 'u-c', name: 'Carl Creator', email: 'carl@x.test', role: 'CREATOR' },
        { userId: 'u-r', name: 'Rita', email: 'rita@x.test', role: 'REVIEWER' },
      ],
    })
    mocked(apiPost).mockResolvedValue({})
    mocked(apiPatch).mockImplementation(async (_p: string, body: Record<string, unknown>) => {
      status = String(body['status'])
      return {}
    })

    const result = await submitPost({ postId: 'w1', reviewers: ['rita@x.test', 'Carl Creator'] }, config)

    expect(result['status']).toBe('IN_REVIEW')
    expect(result['statusLabel']).toBe('In Review')
    expect(result['reviewers']).toEqual([{ userId: 'u-r', name: 'Rita' }])
    expect((result['warnings'] as string[]).join(' ')).toContain("Carl Creator doesn't hold the Reviewer role")
  })

  it('assignReviewers accepts roles-array and legacy role-only members, refuses editor-only', async () => {
    serve({
      '/api/v1/projects/proj-1/members': [
        { userId: 'u-1', name: 'Multi', email: 'm@x.test', role: 'CREATOR', roles: ['CREATOR', 'REVIEWER'] },
        { userId: 'u-2', name: 'Legacy', email: 'l@x.test', role: 'REVIEWER' },
        { userId: 'u-3', name: 'Ed', email: 'e@x.test', role: 'CREATOR', roles: ['CREATOR'] },
      ],
    })
    mocked(apiPost).mockResolvedValue({})
    const r = await assignReviewers(config, 'w1', ['Multi', 'Legacy', 'Ed'])
    expect(r.assigned.map((a) => a.userId)).toEqual(['u-1', 'u-2'])
    expect(r.problems.join(' ')).toContain("Ed doesn't hold the Reviewer role")
  })

  it('list_posts spans every publishing Workflow and filters by window and platform', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [{ id: 't1', platform: 'facebook', label: 'Acme Page', state: 'PUBLISHED', permalink: 'https://fb/1' }],
      '/api/v2/projects/proj-1/work-items/w2/publish-targets': [{ id: 't2', platform: 'instagram', label: '@acme', state: 'PENDING' }],
      '/api/v2/projects/proj-1/work-items/w3/publish-targets': [],
      '/api/v2/projects/proj-1/work-items?': [
        { id: 'w1', displayId: 'MK-1', title: 'One', status: 'PUBLISHED', scheduledFor: '2026-09-01T10:00:00Z' },
        { id: 'w2', displayId: 'MK-2', title: 'Two', status: 'SCHEDULED', scheduledFor: '2026-09-10T10:00:00Z' },
        { id: 'w3', displayId: 'MK-3', title: 'Undated', status: 'DRAFT', scheduledFor: null },
      ],
    })

    const all = await listPosts({}, config)
    expect((all['posts'] as Array<Record<string, unknown>>).map((p) => p['displayId'])).toEqual(['MK-2', 'MK-1', 'MK-3'])
    expect((all['posts'] as Array<Record<string, unknown>>).map((p) => p['statusLabel'])).toEqual(['Scheduled', 'Published', 'Draft'])
    expect(((all['posts'] as Array<Record<string, unknown>>)[1]!['targets'] as Array<Record<string, unknown>>)[0]).toMatchObject({ state: 'PUBLISHED', stateLabel: 'Published' })

    const windowed = await listPosts({ since: '2026-09-05T00:00:00Z' }, config)
    expect((windowed['posts'] as Array<Record<string, unknown>>).map((p) => p['displayId'])).toEqual(['MK-2'])

    const facebookOnly = await listPosts({ platform: 'facebook' }, config)
    expect((facebookOnly['posts'] as Array<Record<string, unknown>>).map((p) => p['displayId'])).toEqual(['MK-1'])
    expect(mocked(apiGet).mock.calls.some((c) => String(c[0]).includes('workflow=MARKETING'))).toBe(true)
    expect(mocked(apiGet).mock.calls.some((c) => String(c[0]).includes('workflow=ENGINEERING'))).toBe(false)
  })

  it('list_posts shows a target’s format only when it is not feed', async () => {
    serve({
      '/api/v2/projects/proj-1/publish-targets': ACCOUNTS,
      '/api/v1/projects/proj-1/workflows': WORKFLOWS,
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [
        { id: 't1', platform: 'facebook', label: 'Acme Page', state: 'PENDING', format: 'feed' },
        { id: 't2', platform: 'instagram', label: '@acme', state: 'PENDING', format: 'reel' },
      ],
      '/api/v2/projects/proj-1/work-items?': [
        { id: 'w1', displayId: 'MK-1', title: 'One', status: 'SCHEDULED', scheduledFor: '2026-09-01T10:00:00Z' },
      ],
    })

    const result = await listPosts({}, config)
    const targets = (result['posts'] as Array<Record<string, unknown>>)[0]!['targets'] as Array<Record<string, unknown>>

    expect(targets[0]!['format']).toBeUndefined()
    expect(targets[1]!['format']).toBe('reel')
  })

  it('submit_review maps the verdict, relays autoTransition, and surfaces a 403 as an error', async () => {
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-preflight': readyPreflight({ nextTransition: null }),
      '/api/v2/projects/proj-1/work-items/w1/publish-targets': [],
      '/api/v2/projects/proj-1/work-items/w1/assets': [],
      '/api/v2/projects/proj-1/work-items/w1': { id: 'w1', status: 'SCHEDULED' },
    })
    mocked(apiPost).mockResolvedValue({ id: 'r1', verdict: 'APPROVED', autoTransition: { applied: true, fromStatus: 'IN_REVIEW', toStatus: 'SCHEDULED' } })

    const result = await submitReview({ postId: 'w1', verdict: 'approve', summary: 'ship it' }, config)
    expect(mocked(apiPost).mock.calls[0]![1]).toEqual({ verdict: 'APPROVED', body: 'ship it' })
    expect(result['autoTransition']).toMatchObject({ applied: true, toStatus: 'SCHEDULED' })
    expect(result['status']).toBe('SCHEDULED')

    mocked(apiPost).mockRejectedValue(new Error('API error 403: You are not an assigned reviewer'))
    const refused = await submitReview({ postId: 'w1', verdict: 'request_changes' }, config)
    expect(String(refused['error'])).toContain('not an assigned reviewer')

    await expect(submitReview({ postId: 'w1', verdict: 'maybe' }, config)).rejects.toThrow(/verdict must be/)
  })
})

describe('nextSlot', () => {
  it('rounds up to the next five-minute mark at or after the given instant', () => {
    expect(nextSlot(new Date('2026-09-04T12:01:01Z')).toISOString()).toBe('2026-09-04T12:05:00.000Z')
    expect(nextSlot(new Date('2026-09-04T12:15:00Z')).toISOString()).toBe('2026-09-04T12:15:00.000Z')
    expect(nextSlot(new Date('2026-09-04T12:46:00Z')).toISOString()).toBe('2026-09-04T12:50:00.000Z')
  })
})

describe('analytics', () => {
  it('get_post_analytics returns the per-destination series and says when nothing has been read yet', async () => {
    serve({
      '/api/v2/projects/proj-1/work-items/w1/publish-metrics': {
        workItemId: 'w1',
        targets: [{ targetId: 't1', platform: 'facebook', latest: { views: 150, likes: 12 }, series: [{ views: 100 }, { views: 150 }] }],
        totals: { views: 150, likes: 12 },
      },
      '/api/v2/projects/proj-1/work-items/w2/publish-metrics': { workItemId: 'w2', targets: [], totals: null },
    })
    const read = await getPostAnalytics({ postId: 'w1' }, config)
    expect((read['totals'] as Record<string, unknown>)['views']).toBe(150)
    expect(read['targets']).toHaveLength(1)
    expect(read['note']).toBeUndefined()

    const empty = await getPostAnalytics({ postId: 'w2', since: '2026-09-01T00:00:00Z' }, config)
    expect(String(empty['note'])).toContain('No snapshot yet')
    expect(mocked(apiGet).mock.calls.some((c) => String(c[0]).includes('since=2026-09-01'))).toBe(true)
  })

  it('list_top_posts passes the ranking filters through', async () => {
    serve({ '/api/v2/projects/proj-1/publish-metrics/top-posts': [{ targetId: 't1', platform: 'instagram', metric: 'likes', value: 40 }] })
    const result = await listTopPosts({ metric: 'likes', platform: 'instagram', limit: 5 }, config)
    expect(result['metric']).toBe('likes')
    expect(result['posts']).toHaveLength(1)
    const url = String(mocked(apiGet).mock.calls[0]![0])
    expect(url).toContain('metric=likes')
    expect(url).toContain('platform=instagram')
    expect(url).toContain('limit=5')
  })
})


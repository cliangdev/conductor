import { describe, it, expect, beforeEach, vi } from 'vitest'

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockRunJob = vi.fn()
const mockCompleteRun = vi.fn()
const mockReadDaemonState = vi.fn()
const mockWriteDaemonState = vi.fn()
const mockRunWorkflowJob = vi.fn()

vi.mock('../daemon/runner.js', () => ({ runJob: mockRunJob }))
vi.mock('../daemon/run-lifecycle.js', () => ({ completeRun: mockCompleteRun }))
vi.mock('../daemon/state.js', () => ({
  readDaemonState: mockReadDaemonState,
  writeDaemonState: mockWriteDaemonState,
}))
vi.mock('../daemon/job-runner.js', () => ({ runWorkflowJob: mockRunWorkflowJob }))

const mockConfig = {
  apiKey: 'test-key',
  projectId: 'proj_123',
  projectName: 'Test Project',
  email: 'test@example.com',
  apiUrl: 'http://localhost:8080',
  maxConcurrentRuns: 1,
}

function makeEvent(overrides: Partial<{
  workflowRunId: string
  eventId: string
  workItemId: string
  workItemTitle: string
  projectId: string
  jobs: Array<{ id: string; runsOn: string }>
}> = {}) {
  return {
    eventId: overrides.eventId ?? 'evt_1',
    type: 'workflow.trigger',
    workflowRunId: overrides.workflowRunId ?? 'run_1',
    workflowId: 'wf_1',
    workflowName: 'Test Workflow',
    workItemId: overrides.workItemId ?? 'iss_1',
    workItemTitle: overrides.workItemTitle ?? 'Test Issue',
    projectId: overrides.projectId ?? 'proj_123',
    trigger: { type: 'status_change', fromStatus: 'DRAFT', toStatus: 'IN_PROGRESS' },
    jobs: overrides.jobs ?? [{ id: 'job_1', runsOn: 'self-hosted' }],
  }
}

function makeBaseState() {
  return {
    pid: 1234,
    startedAt: '2026-04-15T00:00:00.000Z',
    pollMode: 'idle' as const,
    lastPollAt: null,
    consecutiveErrors: 0,
    eventsThisSession: 0,
    activeRuns: [],
    syncQueueSize: 0,
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('RunQueue', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mockRunJob.mockResolvedValue('SUCCESS')
    mockCompleteRun.mockResolvedValue(undefined)
    mockReadDaemonState.mockReturnValue(makeBaseState())
    mockWriteDaemonState.mockReturnValue(undefined)
    mockRunWorkflowJob.mockResolvedValue(undefined)
  })

  // ─── T4.3.1: runs a single self-hosted job ─────────────────────────────────

  it('runs a self-hosted job and calls completeRun', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)
    const event = makeEvent()

    await new Promise<void>((resolve) => {
      mockCompleteRun.mockImplementation(async () => {
        resolve()
      })
      queue.enqueue(event, () => mockConfig)
    })

    expect(mockRunJob).toHaveBeenCalledWith(event, event.jobs[0], mockConfig)
    expect(mockCompleteRun).toHaveBeenCalledWith(event, 'SUCCESS', mockConfig)
  })

  // ─── T4.3.2: skips non-self-hosted jobs ───────────────────────────────────

  it('skips jobs with runsOn != self-hosted', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)

    const event = makeEvent({
      jobs: [
        { id: 'job_hosted', runsOn: 'ubuntu-latest' },
        { id: 'job_self', runsOn: 'self-hosted' },
      ],
    })

    await new Promise<void>((resolve) => {
      let callCount = 0
      mockCompleteRun.mockImplementation(async () => {
        callCount++
        if (callCount === 1) resolve()
      })
      queue.enqueue(event, () => mockConfig)
    })

    // Only the self-hosted job is run
    expect(mockRunJob).toHaveBeenCalledTimes(1)
    expect(mockRunJob).toHaveBeenCalledWith(event, { id: 'job_self', runsOn: 'self-hosted' }, mockConfig)
  })

  // ─── T4.3.3: maxConcurrentRuns=1 queues second event until first completes ─

  it('queues second event when maxConcurrentRuns=1 and first run is active', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)

    let resolveFirst!: () => void
    const firstJobPromise = new Promise<void>((resolve) => {
      resolveFirst = resolve
    })

    const completionOrder: string[] = []

    // First job blocks until firstJobPromise resolves
    mockRunJob
      .mockImplementationOnce(async () => {
        await firstJobPromise
        return 'SUCCESS'
      })
      .mockImplementationOnce(async () => {
        return 'SUCCESS'
      })

    mockCompleteRun.mockImplementation(async (_event: { workflowRunId: string }) => {
      completionOrder.push(_event.workflowRunId)
    })

    const event1 = makeEvent({ workflowRunId: 'run_1', eventId: 'evt_1' })
    const event2 = makeEvent({ workflowRunId: 'run_2', eventId: 'evt_2' })

    queue.enqueue(event1, () => mockConfig)
    queue.enqueue(event2, () => mockConfig)

    // At this point, event1 is active and event2 should be queued
    expect(mockRunJob).toHaveBeenCalledTimes(1)

    // Release the first job
    resolveFirst()

    // Wait for both to complete
    await new Promise<void>((resolve) => {
      const interval = setInterval(() => {
        if (completionOrder.length >= 2) {
          clearInterval(interval)
          resolve()
        }
      }, 10)
    })

    expect(completionOrder).toEqual(['run_1', 'run_2'])
    expect(mockRunJob).toHaveBeenCalledTimes(2)
  })

  // ─── T4.3.4: maxConcurrentRuns defaults to 1 ──────────────────────────────

  it('defaults maxConcurrentRuns to 1 when constructed with no args', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    // Default constructor should serialize jobs
    const queue = new RunQueue()

    let resolveFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => {
      resolveFirst = resolve
    })

    mockRunJob
      .mockImplementationOnce(async () => {
        await firstBlocked
        return 'SUCCESS'
      })
      .mockImplementationOnce(async () => 'SUCCESS')

    const event1 = makeEvent({ workflowRunId: 'run_1' })
    const event2 = makeEvent({ workflowRunId: 'run_2' })

    queue.enqueue(event1, () => mockConfig)
    queue.enqueue(event2, () => mockConfig)

    // Only 1 run started at once
    expect(mockRunJob).toHaveBeenCalledTimes(1)
    resolveFirst()

    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    expect(mockRunJob).toHaveBeenCalledTimes(2)
  })

  // ─── T4.3.5: daemon-state.json activeRuns updated on start/complete ────────

  it('adds activeRun entry when job starts and removes it when job completes', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)

    const baseState = makeBaseState()
    mockReadDaemonState.mockReturnValue(baseState)

    const writeCalls: Array<typeof baseState & { activeRuns: unknown[] }> = []
    mockWriteDaemonState.mockImplementation((state: typeof baseState & { activeRuns: unknown[] }) => {
      writeCalls.push(JSON.parse(JSON.stringify(state)))
    })

    const event = makeEvent({ workflowRunId: 'run_99', workItemTitle: 'My Issue' })

    await new Promise<void>((resolve) => {
      mockCompleteRun.mockImplementation(async () => {
        resolve()
      })
      queue.enqueue(event, () => mockConfig)
    })

    // Allow internal state cleanup to run
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    // First write: job added to activeRuns
    const addWrite = writeCalls.find((s) =>
      (s.activeRuns as Array<{ runId: string }>).some((r) => r.runId === 'run_99')
    )
    expect(addWrite).toBeDefined()
    const activeRun = (addWrite!.activeRuns as Array<{ runId: string; jobName: string; status: string }>).find(
      (r) => r.runId === 'run_99'
    )
    expect(activeRun?.jobName).toBe('job_1')
    expect(activeRun?.status).toBe('running')

    // Last write: job removed from activeRuns
    const removeWrite = writeCalls[writeCalls.length - 1]
    const stillActive = (removeWrite.activeRuns as Array<{ runId: string }>).find(
      (r) => r.runId === 'run_99'
    )
    expect(stillActive).toBeUndefined()
  })

  // ─── T4.3.6: no self-hosted jobs → no runJob calls ────────────────────────

  it('does nothing when event has no self-hosted jobs', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)

    const event = makeEvent({
      jobs: [{ id: 'job_1', runsOn: 'ubuntu-latest' }],
    })

    queue.enqueue(event, () => mockConfig)

    // Give microtasks a chance to run
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    expect(mockRunJob).not.toHaveBeenCalled()
    // completeRun should not be called either since there are no self-hosted jobs
    expect(mockCompleteRun).not.toHaveBeenCalled()
  })

  // ─── T4.3.7: maxConcurrentRuns=2 runs two jobs in parallel ────────────────

  it('runs up to maxConcurrentRuns jobs in parallel', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(2)

    let concurrentCount = 0
    let maxConcurrentObserved = 0

    let resolveFirst!: () => void
    let resolveSecond!: () => void
    const firstBlocked = new Promise<void>((r) => { resolveFirst = r })
    const secondBlocked = new Promise<void>((r) => { resolveSecond = r })

    mockRunJob
      .mockImplementationOnce(async () => {
        concurrentCount++
        maxConcurrentObserved = Math.max(maxConcurrentObserved, concurrentCount)
        await firstBlocked
        concurrentCount--
        return 'SUCCESS'
      })
      .mockImplementationOnce(async () => {
        concurrentCount++
        maxConcurrentObserved = Math.max(maxConcurrentObserved, concurrentCount)
        await secondBlocked
        concurrentCount--
        return 'SUCCESS'
      })
      .mockImplementationOnce(async () => 'SUCCESS')

    mockCompleteRun.mockResolvedValue(undefined)

    const event1 = makeEvent({ workflowRunId: 'run_1', eventId: 'evt_1' })
    const event2 = makeEvent({ workflowRunId: 'run_2', eventId: 'evt_2' })
    const event3 = makeEvent({ workflowRunId: 'run_3', eventId: 'evt_3' })

    queue.enqueue(event1, () => mockConfig)
    queue.enqueue(event2, () => mockConfig)
    queue.enqueue(event3, () => mockConfig)

    // Allow both initial runs to start
    await new Promise<void>((resolve) => setTimeout(resolve, 10))

    expect(mockRunJob).toHaveBeenCalledTimes(2)
    expect(maxConcurrentObserved).toBe(2)

    resolveFirst()
    resolveSecond()
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    expect(mockRunJob).toHaveBeenCalledTimes(3)
  })
})

// ─── RunQueue.enqueueJob (protocol 2) ──────────────────────────────────────────

function makeJobEvent(overrides: Partial<{
  eventId: string
  workflowRunId: string
  jobId: string
  jobRunId: string
  projectId: string
  workflowName: string
}> = {}) {
  return {
    eventId: overrides.eventId ?? 'evt_job_1',
    type: 'workflow.job',
    protocol: 2 as const,
    workflowRunId: overrides.workflowRunId ?? 'run_1',
    jobId: overrides.jobId ?? 'job_a',
    jobRunId: overrides.jobRunId ?? 'jobrun_1',
    projectId: overrides.projectId ?? 'proj_123',
    workflowName: overrides.workflowName ?? 'Weekly SEO Report',
  }
}

describe('RunQueue.enqueueJob (protocol 2)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mockRunJob.mockResolvedValue('SUCCESS')
    mockCompleteRun.mockResolvedValue(undefined)
    mockReadDaemonState.mockReturnValue(makeBaseState())
    mockWriteDaemonState.mockReturnValue(undefined)
    mockRunWorkflowJob.mockResolvedValue(undefined)
  })

  it('calls runWorkflowJob for a workflow.job event and never the legacy runJob', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)
    const event = makeJobEvent()

    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    mockRunWorkflowJob.mockImplementation(async () => { resolveDone() })

    queue.enqueueJob(event, () => mockConfig)
    await done

    expect(mockRunWorkflowJob).toHaveBeenCalledWith(event, mockConfig)
    expect(mockRunJob).not.toHaveBeenCalled()
    expect(mockCompleteRun).not.toHaveBeenCalled()
  })

  it('keys activeRuns entries as runId:jobId and cleans up on completion', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)

    const baseState = makeBaseState()
    mockReadDaemonState.mockReturnValue(baseState)

    const writeCalls: Array<typeof baseState & { activeRuns: unknown[] }> = []
    mockWriteDaemonState.mockImplementation((state: typeof baseState & { activeRuns: unknown[] }) => {
      writeCalls.push(JSON.parse(JSON.stringify(state)))
    })

    const event = makeJobEvent({ workflowRunId: 'run_99', jobId: 'job_seo' })
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    mockRunWorkflowJob.mockImplementation(async () => { resolveDone() })

    queue.enqueueJob(event, () => mockConfig)
    await done
    await new Promise<void>((resolve) => setTimeout(resolve, 20))

    const key = 'run_99:job_seo'
    const addWrite = writeCalls.find((s) =>
      (s.activeRuns as Array<{ runId: string }>).some((r) => r.runId === key)
    )
    expect(addWrite).toBeDefined()

    const removeWrite = writeCalls[writeCalls.length - 1]
    const stillActive = (removeWrite.activeRuns as Array<{ runId: string }>).find((r) => r.runId === key)
    expect(stillActive).toBeUndefined()
  })

  it('trigger and job events can be interleaved and both get processed', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(2)

    let resolveTrigger!: () => void
    let resolveJob!: () => void
    mockRunJob.mockImplementation(async () => { resolveTrigger(); return 'SUCCESS' })
    mockRunWorkflowJob.mockImplementation(async () => { resolveJob() })

    const triggerDone = new Promise<void>((resolve) => { resolveTrigger = resolve })
    const jobDone = new Promise<void>((resolve) => { resolveJob = resolve })

    queue.enqueue(makeEvent(), () => mockConfig)
    queue.enqueueJob(makeJobEvent(), () => mockConfig)

    await Promise.all([triggerDone, jobDone])

    expect(mockRunJob).toHaveBeenCalledTimes(1)
    expect(mockRunWorkflowJob).toHaveBeenCalledTimes(1)
  })
})

// ─── COND-122: no duplicate pickups ────────────────────────────────────────────

describe('RunQueue duplicate pickups', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mockReadDaemonState.mockReturnValue(makeBaseState())
    mockWriteDaemonState.mockReturnValue(undefined)
  })

  it('TP-61: a running job returned by a later poll is not enqueued again', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)
    let finish!: () => void
    mockRunWorkflowJob.mockImplementationOnce(() => new Promise<void>((r) => { finish = r }))

    queue.enqueueJob(makeJobEvent({ eventId: 'evt_a' }), () => mockConfig)
    queue.enqueueJob(makeJobEvent({ eventId: 'evt_b' }), () => mockConfig) // same job, next poll
    finish()
    await vi.waitFor(() => expect(mockRunWorkflowJob).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 10))
    expect(mockRunWorkflowJob).toHaveBeenCalledTimes(1)
  })

  it('TP-61: a queued (not yet running) job is not queued twice, and distinct jobs still run in order', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)
    const order: string[] = []
    let finishFirst!: () => void
    mockRunWorkflowJob.mockImplementation(async (e: { jobId: string }) => {
      order.push(e.jobId)
      if (e.jobId === 'job_a') await new Promise<void>((r) => { finishFirst = r })
    })

    queue.enqueueJob(makeJobEvent({ jobId: 'job_a' }), () => mockConfig)
    queue.enqueueJob(makeJobEvent({ jobId: 'job_b' }), () => mockConfig)
    queue.enqueueJob(makeJobEvent({ jobId: 'job_b' }), () => mockConfig)
    queue.enqueueJob(makeJobEvent({ jobId: 'job_a' }), () => mockConfig)
    finishFirst()
    await vi.waitFor(() => expect(order).toEqual(['job_a', 'job_b']))
    await new Promise((r) => setTimeout(r, 10))
    expect(order).toEqual(['job_a', 'job_b'])
  })

  it('a finished job can be enqueued again (a genuine re-dispatch)', async () => {
    const { RunQueue } = await import('../daemon/run-queue.js')
    const queue = new RunQueue(1)
    mockRunWorkflowJob.mockResolvedValue(undefined)
    queue.enqueueJob(makeJobEvent(), () => mockConfig)
    await vi.waitFor(() => expect(mockRunWorkflowJob).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 10))
    queue.enqueueJob(makeJobEvent(), () => mockConfig)
    await vi.waitFor(() => expect(mockRunWorkflowJob).toHaveBeenCalledTimes(2))
  })

  it('TP-80: a failed poll is logged and retried; the job from the next poll is enqueued once', async () => {
    vi.useFakeTimers()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const job = { eventId: 'evt_p', type: 'workflow.job', payload: makeJobEvent() }
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValue({ ok: true, json: async () => ({ events: [job] }) })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { RunQueue } = await import('../daemon/run-queue.js')
      const { startPoller } = await import('../daemon/poller.js')
      const queue = new RunQueue(1)
      mockRunWorkflowJob.mockImplementation(() => new Promise<void>(() => undefined)) // stays running
      const poller = startPoller(
        () => mockConfig,
        async (events) => {
          for (const e of events) queue.enqueueJob({ ...e.payload, eventId: e.eventId } as never, () => mockConfig)
        },
        { idleIntervalMs: 100, activeIntervalMs: 100 },
      )
      await vi.advanceTimersByTimeAsync(500)
      poller.stop()

      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4)
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Poll error'))
      expect(mockRunWorkflowJob).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

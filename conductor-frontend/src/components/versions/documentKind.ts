const KINDS: Record<string, string> = {
  'prd.html': 'PRD', 'prd.md': 'PRD', 'test-plan.md': 'Test plan', 'critique.md': 'Critique',
  'decisions.md': 'Decisions', 'retro.md': 'Retro', 'tasks.json': 'Tasks',
}

/** The chip a Work Item document gets in history mode's top bar, from its filename; other files get none. */
export function documentKindOf(filename: string): string | undefined {
  return KINDS[filename.toLowerCase()]
}

import { workflowDeclaresPublishTargets } from '@/components/marketing/destinations/publishState'
import type { WorkflowView, WorkItemProperty } from '@/types/workItem'

/** Every optional property, in the order the sidebar and the Workflow editor list them. */
export const WORK_ITEM_PROPERTIES: { value: WorkItemProperty; label: string }[] = [
  { value: 'schedule', label: 'Schedule' },
  { value: 'priority', label: 'Priority' },
  { value: 'milestone', label: 'Milestone' },
  { value: 'appetite', label: 'Appetite' },
  { value: 'health', label: 'Health' },
  { value: 'parent', label: 'Parent' },
  { value: 'dependencies', label: 'Blocked by' },
]

/** What a Workflow that declares nothing shows: every property, except schedule where publishing owns it. */
export function inferredProperties(publishing: boolean): Set<WorkItemProperty> {
  const all = WORK_ITEM_PROPERTIES.map((p) => p.value)
  return new Set(publishing ? all.filter((p) => p !== 'schedule') : all)
}

/**
 * The optional properties to show for a Workflow's items.
 *
 * A declared list (even `[]`) is exactly what to show. An absent/null key infers today's behaviour. While
 * the view is still loading (undefined) we infer with schedule hidden: showing Schedule first and then
 * removing it flashes a wrong section on a PRD, whereas a Workflow that does use it just gains the row
 * once loaded.
 */
export function workflowProperties(view: WorkflowView | null | undefined): Set<WorkItemProperty> {
  if (!view) {
    const set = inferredProperties(false)
    set.delete('schedule')
    return set
  }
  if (Array.isArray(view.properties)) return new Set(view.properties)
  return inferredProperties(workflowDeclaresPublishTargets(view))
}

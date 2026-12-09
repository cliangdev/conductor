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
 * A declared list (even `[]`) is exactly what to show. An absent/null key infers today's behaviour.
 * While the view is still loading nothing optional is shown, so no section flashes in and out (and the
 * delivery sections do not fire their requests on Workflows that never use them). If the view could not
 * be loaded (`settled` with no view), fall back to the inferred set so nothing a Workflow uses goes missing.
 */
export function workflowProperties(
  view: WorkflowView | null | undefined,
  settled = view != null,
): Set<WorkItemProperty> {
  if (!view) return settled ? inferredProperties(false) : new Set()
  if (Array.isArray(view.properties)) return new Set(view.properties)
  return inferredProperties(workflowDeclaresPublishTargets(view))
}

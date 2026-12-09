-- The MARKETING_AUTOPILOT example Workflow declares `properties: ["schedule"]`, but V210 only covered the five
-- built-ins that are seeded into every workspace. This brings workspaces that installed the autopilot Workflow along,
-- the same way V210 did: header JSON plus every snapshot of that header.
--
-- Only the Workflow as installed is touched: the header's definition id is MARKETING_AUTOPILOT, it still carries the
-- example's noun (Post) and has no `properties` key yet. The row name is not matched: installs come from
-- createWorkflow, which keeps whatever name was requested. A customised noun or an existing declaration is left alone. Display-only key,
-- ignored by older code. Replays and a database with zero projects are no-ops.
CREATE TEMP TABLE autopilot_workflow_properties (slug text PRIMARY KEY, noun text NOT NULL, props jsonb NOT NULL);

INSERT INTO autopilot_workflow_properties (slug, noun, props) VALUES
 ('MARKETING_AUTOPILOT', 'Post', '["schedule"]');

-- Snapshots first: they are matched through the header, whose definition the second statement rewrites.
UPDATE workflow_definition_versions v
SET definition = v.definition || jsonb_build_object('properties', c.props)
FROM autopilot_workflow_properties c
WHERE v.definition ->> 'id' = c.slug
  AND NOT (v.definition ? 'properties')
  AND EXISTS (
      SELECT 1 FROM workflow_definitions w
      WHERE w.id = v.workflow_definition_id
        AND w.definition ->> 'id' = c.slug
        AND w.definition ->> 'noun' = c.noun
        AND NOT (w.definition ? 'properties'));

UPDATE workflow_definitions w
SET definition = w.definition || jsonb_build_object('properties', c.props),
    updated_at = NOW()
FROM autopilot_workflow_properties c
WHERE w.definition ->> 'id' = c.slug
  AND w.definition ->> 'noun' = c.noun
  AND NOT (w.definition ? 'properties');

DROP TABLE autopilot_workflow_properties;

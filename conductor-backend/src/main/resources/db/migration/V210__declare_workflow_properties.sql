-- Built-in lifecycle Workflows now declare which built-in Work Item properties their items carry (`properties`),
-- so the detail sidebar shows only those. New workspaces get it from the seed JSON; this brings existing ones
-- along, the same way V203 did for descriptions: header JSON plus every snapshot of that header.
--
-- Only built-ins still as seeded are touched: the header is named after its slug and has no `properties` key yet.
-- A customised or reused-slug workflow under another name is left alone. Display-only key, ignored by older code.
-- Replays and a database with zero projects are no-ops.
CREATE TEMP TABLE built_in_workflow_properties (slug text PRIMARY KEY, props jsonb NOT NULL);

INSERT INTO built_in_workflow_properties (slug, props) VALUES
 ('ENGINEERING', '["priority","milestone","appetite","health","parent","dependencies"]'),
 ('TASK', '["priority","milestone","parent","dependencies"]'),
 ('MARKETING', '["schedule"]'),
 ('MARKETING_CHANGES', '[]'),
 ('CREATORS', '[]');

-- Snapshots first: they are matched through the header, whose definition the second statement rewrites.
UPDATE workflow_definition_versions v
SET definition = v.definition || jsonb_build_object('properties', c.props)
FROM built_in_workflow_properties c
WHERE v.definition ->> 'id' = c.slug
  AND NOT (v.definition ? 'properties')
  AND EXISTS (
      SELECT 1 FROM workflow_definitions w
      WHERE w.id = v.workflow_definition_id
        AND w.name = c.slug
        AND w.definition ->> 'id' = c.slug
        AND NOT (w.definition ? 'properties'));

UPDATE workflow_definitions w
SET definition = w.definition || jsonb_build_object('properties', c.props),
    updated_at = NOW()
FROM built_in_workflow_properties c
WHERE w.definition ->> 'id' = c.slug
  AND w.name = c.slug
  AND NOT (w.definition ? 'properties');

DROP TABLE built_in_workflow_properties;

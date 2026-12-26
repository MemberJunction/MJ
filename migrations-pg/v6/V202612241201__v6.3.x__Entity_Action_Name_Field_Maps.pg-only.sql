-- PostgreSQL only: the SQL Server baseline already holds these values. They say which view column
-- names the entity action, so that hiding the action's computed name also hides these copies of it
-- before CodeGen first runs.
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'EntityAction'
WHERE "ID" IN (
  'A06BAC2D-D59E-4D0E-BA24-DB99A3D7F4C5', -- MJ: Action Execution Logs
  '5B5717F0-6F36-EF11-86D4-6045BDEE16E6', -- MJ: Entity Action Filters
  '7C4C17F0-6F36-EF11-86D4-6045BDEE16E6', -- MJ: Entity Action Invocations
  '9F5817F0-6F36-EF11-86D4-6045BDEE16E6'  -- MJ: Entity Action Params
) AND COALESCE("RelatedEntityNameFieldMap", '') = '';

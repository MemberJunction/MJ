---
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/record-cloning": patch
---

Only an Owner may now create, change or delete the records that define access: Entity Permissions, Entity Field Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles, and only an Owner may turn an entity's EnableFieldLevelSecurity on or off. Cloning an Application or an Action now requires an Owner. On MJ: Users, no save or delete may leave the platform without an active Owner other than the system user, and only an Owner may change the EmployeeID, LinkedRecordType, LinkedEntityID and LinkedEntityRecordID links on a user record. Metadata sync and CodeGen run as the system user and are unaffected. Deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.

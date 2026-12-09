---
"@memberjunction/core": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Only an Owner may now create, change or delete the records that define access: Entity Permissions, Entity Field Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles, plus an entity's EnableFieldLevelSecurity flag. On a stock install the Developer (and for most of these, Integration) role could write all of them, so a non-Owner holding Developer could grant a role they hold access they were never given. The rule is enforced in the server entity classes, so it covers every entity-object write path and cannot be skipped with ReplayOnly; metadata sync, CodeGen, runtime schema updates, Open App installs and magic-link provisioning run as the system user and are unaffected. Cloning an Application (which copies its Application Roles) or an Action (which copies its Action Authorizations) now requires an Owner, as cloning a Role already did.

MJ: Users gains two rules: no save or delete may leave the platform without an active Owner other than the system user (Owners included), and a non-Owner may no longer change the EmployeeID / LinkedRecordType / LinkedEntityID / LinkedEntityRecordID links on their own record, which row-level security filters can scope through. Upgrade note: deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.

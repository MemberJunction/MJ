---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/sql-dialect": minor
---

Harden conversation read and write authorization across conversation-family entities, child records, single-record resolvers, saved queries, mention notifications, and PostgreSQL caller SQL screening. Add `Feedback Reviewer` and audited `Support & Compliance` roles, scope feedback queries to the caller unless holding `Feedback Reviewer`, and remove default `Developer`/`Integration` grants on conversation-family entities.

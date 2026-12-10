---
"@memberjunction/generic-database-provider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/lists": minor
"@memberjunction/templates": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-entities": minor
"@memberjunction/record-comparison": minor
"@memberjunction/record-cloning": minor
"@memberjunction/core": minor
"@memberjunction/sqlserver-dataprovider": minor
---

Validate key values before they go into server-built SQL. A record load refuses a value for a UUID key that is not a well-formed UUID. List member reads, Template.Run, skill export and the List Detail duplicate check build their filters from the loaded record's ID or from validated, escaped values, and do not return database error text. Record comparison and record clone Plan and Describe accept only the entity's primary key fields in a key, and build the clause from those field names. `CompositeKey.ToWhereClause` accepts only field names in identifier form (plain, `[bracketed]` or `"quoted"` parts joined by `.`) and only string, number, bigint, boolean, Date or empty values, and throws for any other key before it builds text.

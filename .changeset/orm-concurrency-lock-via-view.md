---
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Fix every checked update failing with "SELECT permission was denied" for a SQL Server login that is not db_owner. The concurrency check's locked read (`WITH (UPDLOCK, ROWLOCK)`) now goes through the entity's `BaseView`, which MJ's data roles can read, instead of the base table, which they cannot. An entity with no `BaseView` now fails the save loudly instead of skipping the check. New integration test IT232 saves through a throwaway `cdp_UI` login so a base-table read in a provider path is caught before release.

---
"@memberjunction/cli": patch
---

`mj migrate` and `mj doctor` now say when the configured SQL Server database does not exist. SQL Server reports a missing database as a failed login, so the commands used to blame the credentials. After a login failure they make one short connection to `master` with the same login to tell a missing database, a database the login cannot open, and a wrong password apart.

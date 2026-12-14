---
"@memberjunction/core": patch
"@memberjunction/server": patch
---

Failed entity saves and deletes no longer return the executed SQL to the caller. The caller gets the database's own message without the statement, its parameters or the provider's "Error executing SQL" wrapper; the server log keeps the full text. MJServer's GraphQL server also removes provider SQL from any error message before it is sent.

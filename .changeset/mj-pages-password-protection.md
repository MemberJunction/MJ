---
"@memberjunction/core": minor
"@memberjunction/encryption": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/public-pages-core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-pages": minor
"@memberjunction/ng-dashboards": minor
---

Add native per-page password protection for MJ Pages, including reusable salted `scrypt` password hashing and memorable passcode generation in `@memberjunction/encryption`, additive SQL Server and PostgreSQL migrations for `MJ: Pages` (`IsPasswordProtected`, `PasswordHash`, `PasswordHint`, `PasswordUpdatedAt`), server-only field registration and snapshot omission across `@memberjunction/core` and the SQL Server / PostgreSQL data providers, strict server-side `PasswordHash` redaction and write guards in `MJPageEntityServer`, the `Pages: Set Page Password` server action, BrandKit-styled zero-leak SSR unlock gate with signed HttpOnly cookies and brute-force rate limiting in `PagesEdgeRouter`, and the Password Protection authoring panel in `@memberjunction/ng-pages` and the Pages Explorer dashboard.

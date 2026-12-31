---
"@memberjunction/core-entities": patch
"@memberjunction/server": patch
---

Re-sync generated entity classes, Zod schemas, and GraphQL types (`MJCoreEntities` and `MJServer`) with live CodeGen output after recent Inbox/Agent Inbox metadata updates, removing 4 stale virtual FK-name fields (`MJ: Calendar Availability Accounts.InboxAccount`, `MJ: Inbox Entity Links.Message`, `MJ: Inbox Messages.Account`, `MJ: Inbox Threads.Account`) and resolving both `CodeGen drift gate` and PostgreSQL `codegen-determinism.CD3`.

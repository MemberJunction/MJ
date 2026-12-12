---
"@memberjunction/sqlserver-dataprovider": patch
---

An error a trigger or procedure raises on purpose (`THROW` / `RAISERROR`, error number 50000 or above) now reaches the caller as the text it raised. The executed statement is no longer appended to the message a save result shows; it stays on the error's `SQLDetail` property. Engine errors keep the full statement in the message as before.

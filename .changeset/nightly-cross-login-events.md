---
"@memberjunction/core": patch
"@memberjunction/integration-test-suite": patch
---

A shared engine now applies saves and deletes made through another login on the same PostgreSQL database. It used to treat a second login as a different database, so for example a new conversation share was not recognized until the engine reloaded. Also fixes the TG5 integration check, which deleted a record that was still attached to a completed transaction group.

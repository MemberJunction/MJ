---
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
---

Document the usage and read limits that are on by default. The MJServer README has a new section, "Usage and read limits", that lists the defaults, what counts toward each one, and which `mj.config.cjs` setting to raise for each refusal message. If `limits.Budgets.PerUserPerDay.MaxCostUsd` is set as well as `usage.DailyCostUsd`, the lower of the two applies to direct AI calls.

When Send Single Message is refused by a send policy, the server log now gives the reason, such as the daily recipient limit. The caller still sees only "Message could not be authorized", and the log doesn't include recipient addresses.

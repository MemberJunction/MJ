---
'@memberjunction/postgresql-dataprovider': patch
---

fix: a DATE column is parsed to UTC midnight, the same shape the SQL Server driver delivers, so a calendar day renders as its stored day regardless of where the API server runs

node-postgres' default parser builds a `date` value at local midnight on the API server, so a stored 2026-11-20 reached the framework as 2026-11-19T23:00Z on a server in Berlin, and every display path that reads the UTC parts of a date-only value (the form field since #4177, the grid, cards and detail panel since #4501) showed the 19th. The provider now registers a DATE parser beside its numeric and bigint ones that returns UTC midnight; timestamps keep the pg defaults. `ParseDateOnly` and `PG_DATE_OID` are exported for hosts that build their own pool.

**Behavior change for custom server code.** The value changes on every server whose time zone is not at a zero UTC offset at midnight on that date, including servers behind UTC, where the day was already right: a stored 2026-11-20 used to arrive as 2026-11-20T05:00Z in New York and now arrives as 2026-11-20T00:00Z. On a server behind UTC, MemberJunction's own rendering and saving behave as before; on one ahead of UTC they are what this change fixes. Custom code that handles these values itself needs two things: read the day with the UTC getters (`getUTCDate()`, not `getDate()`), and when writing through its own `pg` query pass `value.toISOString()`, not the `Date`. node-postgres serializes a `Date` parameter in local time, so on a server behind UTC a UTC-midnight `Date` sent as-is is stored as the previous day.

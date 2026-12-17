---
"@memberjunction/ng-base-forms": patch
---

A `datetime` or `datetimeoffset` field edited through the form's date picker now saves the picked day in the browser's time zone and keeps the time of day the field already had. Before, the picked day was saved as midnight UTC, so west of Greenwich the saved value read back as the evening of the previous day (pick 26 November, read `11/25/2026, 7:00:00 PM` in New York). The picker also opens on the local day, the day read mode shows. `date` columns are unchanged.

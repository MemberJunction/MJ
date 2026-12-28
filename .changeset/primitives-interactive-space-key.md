---
"@memberjunction/ui-primitives-core": patch
---

Fix keyboard and screen reader behavior of interactive `mj-card` and `mj-stat-tile`. Space no longer scrolls the page before activating, keys pressed on a nested control no longer activate the card or tile around it, and a card or tile that only navigates is no longer announced as an unpressed toggle. Adds an optional `Pressed` input, matching `mj-row`, for cards and tiles that really are toggles.

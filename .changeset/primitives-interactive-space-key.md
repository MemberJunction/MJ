---
"@memberjunction/ui-primitives-core": patch
---

Fix keyboard and screen reader behavior of interactive `mj-card` and `mj-stat-tile`, in both the Angular and React bindings. Space no longer scrolls the page before activating, keys pressed on a nested control or with a modifier key no longer activate the card or tile around it, and a card or tile that only navigates is no longer announced as an unpressed toggle. Adds an optional `Pressed` input, matching `mj-row`: `aria-pressed` now comes from `Pressed` alone, and `Selected` is styling only. If you bound `Selected` on an interactive card or tile to make a toggle, bind `Pressed` instead.

---
"@memberjunction/ng-explorer-core": patch
---

Fix an Explorer record link that could open to an empty page: the "Records N" pill showed, with no tab strip and no content (#7515). The records Golden Layout now initializes as soon as its container first gets a size. A ResizeObserver replaces the time-boxed 5 × 50 ms retry, which gave up when the container stayed 0×0 for longer than ~250 ms. The shell's loading class is renamed from the generic `hidden` to `shell-container--loading`, so a host app's global `.hidden { display: none !important; }` rule can no longer collapse the loading shell to 0×0.

---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/integration-test-suite": patch
---

Upgrade Unified Inbox attachment preview tiles to render real lazily hydrated raster image thumbnails (via `IntersectionObserver` and a bounded LRU object-URL cache with deterministic `URL.revokeObjectURL` teardown), inline `<video>` and `<audio>` players with single-active playback coordination and Preview Pane expansion across L0/L1 DOM, React 19 (`L1R`), and Angular (`L1A`/`L3A`), plus magic-byte raster thumbnail verification and expanded provider support across Teams `hostedContents`, Outlook, Gmail, OneDrive/SharePoint, and LocalJson.

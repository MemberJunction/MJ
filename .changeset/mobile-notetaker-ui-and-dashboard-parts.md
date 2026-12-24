---
"@memberjunction/mobile-app": patch
---

Add accessible React Native UI components, lifecycle presenter, runtime factory, route (`/notetaker`), and Home/Voice/Chat entry points wired to `MobileNotetakerController`. Replace desktop-only placeholders in mobile dashboards for supported `View`, `Query`, `Artifact`, and spec-backed `Component` parts using `@memberjunction/viewing-core`, `@memberjunction/dashboards-core`, and `ComponentRenderer` (`DomComponentHost`), preserving graceful fallback only for desktop-only compiled Angular widgets, WebURL embeds, and unknown custom panels.

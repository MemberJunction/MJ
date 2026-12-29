---
"@memberjunction/artifacts-core": patch
"@memberjunction/video-studio-core": patch
"@memberjunction/video-studio-render-worker": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add unified MediaProjectSpec L0 core (Image, Audio, and Video production specs, fractional lexicographic OrderKey generator, derived master timeline calculator, strict 512 KiB / zero-base64 / zero-HTML / zero-word-timing validator including audio track duration caps), Brand Kit 0/1/N/pinned policy resolver with WCAG AA neutral editorial fallback, pure Yjs CRDT Media codec and native Media room support in ArtifactCollaborationServer (including empty-Content Configuration hydration and Video Production MediaProjectSpec file-link / poster reconciliation), lossless bidirectional VideoGenerationSpec 1.0 compatibility adapters with sub-millisecond timing preservation and per-beat slotted beat module types, TimelineRange / ImageRegion anchored comments plus Media Suggesting View normalization, and updated server bootstrap class-registration manifests.

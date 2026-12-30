---
"@memberjunction/artifacts-core": patch
"@memberjunction/diagram-core": patch
---

Add the `@memberjunction/diagram-core/formats` import/export codecs (`.vsdx`, `.drawio`, `.lucid` Standard Import, all five Mermaid dialects, and reconstructed SVG) with strict XXE/ZIP-bomb hardening, and add the `CreateDiagramArchiveAdapter` implementation and opt-in strict ZIP validation options (`RejectDuplicateNames`, `StrictHeaderValidation`, `OpcCanonicalDuplicateCheck`) in `@memberjunction/artifacts-core` while preserving default Office archive extraction behavior.

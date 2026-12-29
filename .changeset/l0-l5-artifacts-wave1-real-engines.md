---
"@memberjunction/artifacts-core": patch
"@memberjunction/core-entities": patch
"@memberjunction/global": patch
---

Lift real production headless artifact engines (SpreadsheetEngine, SlideDeckEngine, SlideDeckPptxEngine, DocumentDesignPresets, pure DocumentBlock/frozen-snapshot/lock helpers, BrandKit pure theme/policy derivation, and Office binary/XML adapters for DOCX/XLSX/PPTX/ODF) into pure L0 `@memberjunction/artifacts-core` and rewire `@memberjunction/core-entities` to import and delegate with zero duplicated engine implementation. Ratchet down the obsolete `StaticNumericLiteralCompliance` baseline entries in `@memberjunction/global` after documenting all lifted spreadsheet constants.

---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ng-artifacts": minor
---

Integrate `MJ: Brand Kits` into MJ Slides (`SlideDeckEngine.DeriveThemeFromBrandKit`, `ApplyBrandKitToDeck`, `ExtractBrandKitEditorialGuidance`, and `SlideDeckPptxEngine` theme/logo/footer polish), add `list_brand_kits` and `apply_brand_kit` agent tools to `SlideDeckToolLibrary`, add a self-contained zero-dependency offline HTML presentation exporter (`BuildStandaloneHtmlDeck`, `SlideDeckExportService.ExportToStandaloneHtmlPackage` / `ExportToStandaloneHtmlPackageAsync` / `ResolveOfflineAssetsAsDataUris` / `DownloadStandaloneHtmlAsync`) that automatically fetches and inlines external brand logos and slide images as base64 data URIs, wire the Brand Kit picker and Offline HTML export into `SlideDeckArtifactViewerComponent`, and add a declarative `Presentation Builder` AI skill under `metadata/ai-skills/`.

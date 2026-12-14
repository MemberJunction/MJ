---
"@memberjunction/core-entities": patch
"@memberjunction/theme-engine": patch
"@memberjunction/communication-engine": patch
---

Extend `BrandKitEngine` with multi-entity caching (`MJ: Brands`, `MJ: Brand Kits`, `MJ: Brand Kit Assets`, `MJ: Brand Kit Versions`), immutable version publishing (`PublishBrandKitVersion`), and pin-vs-follow-latest resolution (`ResolveBrandKit`); add `CanonGraphEngine` polymorphic scope lookups (`GetGraphsForScope`, `GetGraphsForScopes`, `GetGraphsForBrand`); add `ThemeEngine` BrandKit CSS token synchronization; and wire `CommunicationSender.BrandKitID` inheritance into template context resolution.

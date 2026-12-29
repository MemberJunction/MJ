---
"@memberjunction/core-entities-server": patch
---

The test that checks where a metadata push opens its server operation now expects the third call added with `MJ: Entity Fields` creation (#8185). The package also declares the MetadataSync source as a test input, so CI runs this test when that source changes instead of replaying a cached pass.

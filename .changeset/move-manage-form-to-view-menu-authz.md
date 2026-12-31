---
"@memberjunction/core": minor
"@memberjunction/ng-base-forms": minor
---

Move "Manage this form" from a standalone toolbar button next to View into the bottom of the View dropdown menu labeled `Advanced...` after a divider bar, gated by the new `Forms: Manage Form` authorization (`Developer` and `Integration` roles granted by default). When unauthorized or hidden, neither `Advanced...` nor a trailing divider renders.

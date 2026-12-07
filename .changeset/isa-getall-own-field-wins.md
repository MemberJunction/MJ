---
"@memberjunction/core": patch
---

`BaseEntity.GetAll()` on an IS-A child: when the child declares a field with the same name as a virtual field of its parent (e.g. a subtype's own `Status` beside the parent's virtual `Status`), the child's own value is returned, so the child's change is no longer hidden from Record Changes.

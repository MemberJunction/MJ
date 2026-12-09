---
"@memberjunction/ng-base-forms": patch
---

Fix three form-field dirty/rewind UX issues in `MjFormFieldComponent`: hide the original-value rewind indicator on unsaved new records (`!Record.IsSaved`), switch the original-value popover to viewport-clamped `position: fixed` positioning with automatic above/below flipping and scroll/Escape/outside-click dismissal so it never clips inside overflow-constrained form sections, and keep label action icons tightly inline beside the label without orphan wrapping.

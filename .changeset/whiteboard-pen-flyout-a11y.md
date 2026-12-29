---
"@memberjunction/ng-whiteboard": patch
---

Move the whiteboard Pen, Text, and Shape toolbar flyouts out of their trigger `<button>` elements into sibling containers, replace clickable swatch `<span>` elements with accessible `<button type="button">` controls (`aria-label` and `aria-pressed`) inside labelled `role="toolbar"` groups, and add keyboard arrow-key navigation, `Enter`/`Space` selection, and `Escape` dismissal with focus restoration to the tool trigger button.

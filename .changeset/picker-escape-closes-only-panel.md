---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-trees": patch
---

`mj-combobox`, `mj-datepicker`, and `mj-tree-dropdown`: pressing Escape while the picker panel is open now cancels and stops the key before host dialog or popover listeners run, closes only the picker panel, and returns focus to the input or trigger (#5415). When the picker panel is closed, Escape propagates normally so a second Escape closes the surrounding `mj-dialog` or popover.

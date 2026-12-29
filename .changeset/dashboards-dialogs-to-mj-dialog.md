---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-dashboards": patch
---

Add an optional `AriaDescribedBy` input to `MJDialogComponent` so `alertdialog` and confirmation modals can bind their summary text to `aria-describedby`, and migrate Action Pin Config, Action Pin Runner, and Dashboard Layer Bar Reset Confirm in `@memberjunction/ng-dashboards` from hand-rolled overlays onto `<mj-dialog>` with `<mj-dialog-actions>` and `mjButton`. All three modals now move focus in on open, trap Tab inside, close once on Escape, restore focus to their trigger on close, align footer buttons on default size with secondary Cancel, and keep Home's Add Pin drawer under `--mj-z-dialog`.

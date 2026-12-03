---
"@memberjunction/ng-dashboards": patch
---

Home and Dashboard Editor dialogs: migrate Action Pin Config, Action Pin Runner, and Dashboard Layer Bar Reset Confirm from hand-rolled modal overlays onto `<mj-dialog>` with `<mj-dialog-actions>` and `mjButton`. All three modals now move focus in on open, trap Tab inside, close once on Escape, restore focus to their trigger on close, respect phone sheet/full presentation, and align Home's Add Pin drawer with `--mj-z-drawer` under `--mj-z-dialog`.

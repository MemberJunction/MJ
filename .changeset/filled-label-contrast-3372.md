---
"@memberjunction/ng-agent-requests": patch
"@memberjunction/ng-ai-test-harness": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-composer": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-deep-diff": patch
"@memberjunction/ng-entity-relationship-diagram": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-settings": patch
"@memberjunction/ng-flow-editor": patch
"@memberjunction/ng-forms": patch
"@memberjunction/ng-list-management": patch
"@memberjunction/ng-record-changes": patch
"@memberjunction/ng-resource-permissions": patch
"@memberjunction/ng-shared-generic": patch
"@memberjunction/ng-testing": patch
"@memberjunction/ng-timeline": patch
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-versions": patch
"@memberjunction/theme-engine": patch
---

Filled `mjButton` labels, and solid status badges and chips, now pass WCAG AA (4.5:1) in both themes at rest, hover and press (MJ#3372). New tokens `--mj-status-on-success`, `--mj-status-on-error` and `--mj-status-on-info` are near-black in both themes, like the existing `--mj-status-on-warning`. They replace `--mj-text-inverse` on solid `--mj-status-*` fills in 125 rules. 17 hover rules that darkened those fills now use the paired hover fill. `--mj-brand-on-primary` is now near-black in dark mode, because the dark primary fill gets lighter on hover and press. New `--mj-status-{success,warning,error}-hover` fills make status buttons lighter on hover, and the stock press no longer composites through `opacity: .9`. ThemeEngine's contrast report checks every button label at 4.5:1 instead of 3:1. A new `check:on-color-pairing` gate rejects `--mj-text-inverse` on a solid status fill.

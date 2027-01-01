---
"@memberjunction/ng-notifications": patch
---

Stamp `BaseNotificationCardComponent` with `StampClassName(BaseNotificationCardComponent, 'BaseNotificationCardComponent')` so `ClassFactory` lookups for custom notification cards resolve reliably across code-split and minified Angular/esbuild chunks.

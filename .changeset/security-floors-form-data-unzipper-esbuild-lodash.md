---
"@memberjunction/doc-utils": patch
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
"@memberjunction/code-execution": patch
"@memberjunction/global": patch
"@memberjunction/mobile-app": patch
"@memberjunction/excel-addin": patch
"@memberjunction/realtime-widget": patch
"@memberjunction/work-queue-aws": patch
"@memberjunction/work-queue-azure": patch
"@memberjunction/work-queue-gcp": patch
---

Raise four dependency floors to the versions that fix open security advisories: `form-data` to `^4.0.6` (doc-utils), `unzipper` to `^0.12.5` (core-actions), `lodash` to `^4.18.1` (ai-agents, code-execution, global; `4.18.1` exactly in mobile-app), and the `esbuild` development dependency to `^0.28.1` (excel-addin, realtime-widget, work-queue-aws, work-queue-azure, work-queue-gcp).

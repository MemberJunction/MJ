---
"@memberjunction/core": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ng-base-application": minor
"@memberjunction/ng-shared": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-explorer-app": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/mobile-app": minor
---

Add two complementary Explorer and Chat navigation primitives:

1. **Pluggable Entity → App Record Opener Registry (`BaseEntityRecordOpener`)**: `NavigationService.OpenEntityRecord` now resolves priority-ordered `BaseEntityRecordOpener` subclasses (registered via `@RegisterClassEx`, with lazy chunk discovery and `{ ForceEntityForm: true }` opt-out for raw-table surfaces like Data Explorer) before falling back to the generic Entity Form. Ships built-in `InboxThreadRecordOpener` (`MJ: Inbox Threads`) and `InboxMessageRecordOpener` (`MJ: Inbox Messages`, minimal `ResultType: 'simple'`, `Fields: ['ThreadID']` lookup) so clicking Inbox citations opens Unified Inbox zoomed directly to `?thread=<id>`.
2. **Direct `OpenApp` Navigation Chips in Chat**: Extends `@memberjunction/ai-core-plus` and `@memberjunction/ng-conversations` to parse, sanitize (rejecting prototype-pollution keys, unsafe schemes, control characters, and XSS), and render both `@{type:"app",...}` and `[[app:...]]` inline app-navigation chips, bubbling a Router-free `(OpenApp)` event up to Explorer Chat hosts wired to `NavigationService.SwitchToAppByNameOrID`, with matching guidance in the Loop agent system prompt and Inbox Management skill.

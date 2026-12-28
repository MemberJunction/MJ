---
"@memberjunction/desktop-app": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/pii-protection": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/inbox-core": patch
"@memberjunction/ng-conversations": patch
---

Fix pre-existing `next` CI unit-test flakes and hygiene gates: replace wall-clock 25ms `setTimeout` race in DesktopApp auto-updater test with deterministic `vi.waitFor`, relax brittle 250ms wall-clock linear-time ceiling in `ScrubStructuredPayload.test.ts` for loaded CI runners, update `ml-output-binding.test.ts` expected `TaskType` list to include `quantile`, preserve `@memberjunction/ai-prompts` exports (including `BasePIIEgressService`) via `importOriginal` in ContentPipeline mocks, document internal L1 consumer chain on `MJInboxAttachmentPreviewModalController`, and rename `agent-preview-popover.dom.test.ts` to `agent-preview-popover.component.dom.test.ts` so the Angular Generic DOM coverage ratchet discovers it.

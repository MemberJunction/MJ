# `@memberjunction/artifacts-core`

Framework-free, MemberJunction-free artifact utilities lifted from `@memberjunction/ng-artifacts`.

## Entry Points

- **`@memberjunction/artifacts-core` (`L0`)**: Bounded Myers `O((M+N)D)` sequence and line diff engine with Patience-style linear anchor fallback (`ComputeBoundedSequenceDiff`, `ComputeLineDiff`). Zero DOM or framework dependencies.
- **`@memberjunction/artifacts-core/dom` (`L1`)**: DOMPurify HTML/SVG sanitization and CSP-hardened sandboxed preview/print helpers (`EscapeHtml`, `SanitizeHtmlForSandboxedFrame`, `SanitizeSvgForSandboxedFrame`, `BuildSandboxedHtmlDocument`, `OpenHtmlInSandboxedWindow`, `PrintHtmlInSandboxedIframe`).

## Consumers

- [`@memberjunction/ng-artifacts`](../../Angular/Generic/artifacts) (`L3A`)

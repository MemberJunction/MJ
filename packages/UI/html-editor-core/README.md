# `@memberjunction/html-editor-core`

Framework-free, MemberJunction-free DOM-native WYSIWYG HTML editor core lifted from `@memberjunction/ng-html-editor`.

## Entry Points

- **`@memberjunction/html-editor-core` (`L0`)**: Pure TypeScript types, constants, safe link/URI normalization (`FindLinks`, `FindTrailingLink`, `IsSafeHref`, `NormalizeHref`), and toolbar command descriptors (`DEFAULT_TOOLBAR_ITEMS`, `HTML_EDITOR_COMMAND_DESCRIPTORS`, `DescribeCommand`, `AriaKeyShortcuts`). Zero DOM or framework dependencies.
- **`@memberjunction/html-editor-core/dom` (`L1`)**: Full DOM-native `HtmlEditorEngine`, boundary-only sanitization (`CleanForLoad`, `CleanForPaste` via DOMPurify), HTML load/serialize (`SetHTML`, `GetHTML`), block/inline formatting, undo stack, clipboard handling, and semantic HTML diff (`DiffHtml`, `IsSemanticallyEqual`).

## Consumers

- [`@memberjunction/ng-html-editor`](../../Angular/Generic/html-editor) (`L1A`)

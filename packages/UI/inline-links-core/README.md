# @memberjunction/inline-links-core

**Layer: L1** — framework-agnostic DOM controller helpers for MemberJunction inline in-app link
chip editors. Zero framework and zero MJ core dependencies (only `@memberjunction/global` for the
shared token grammar), so Angular, React, Svelte or plain-DOM hosts can mount the same editor
surface.

| Concern | Package |
|---|---|
| Token grammar — `ParseInAppLinkTokens`, serializers, offset/edit helpers, scheme safety | `@memberjunction/global` (shared runtime) |
| **contenteditable surface: hydrate / serialize / caret mapping (this package)** | `@memberjunction/inline-links-core` (L1) |
| MJ-metadata chip model (icons, labels, PK resolution) + picker search | `@memberjunction/entity-forms-core` (L2) |
| Angular components `<mj-inline-link-chip/-text/-editor/-picker>` | `@memberjunction/ng-base-forms` (L3A) |

## API

- `RenderEditorContent(root, value, resolveView, removable, isLinkEnabled?)` — replaces `root`'s
  children with text nodes + atomic, non-editable chips (no `innerHTML`). Each chip carries its
  exact raw token in `data-ilink-token`, so load → edit → save never rewrites a token. A value
  ending in `\n` gets a tagged placeholder `<br>` so the empty last line stays caret-able.
- `SerializeEditorNodes(node)` — DOM → exact stored text (chips → raw tokens, `<br>` / browser
  blocks → `\n`, placeholders → nothing).
- `IsCanonicalEditorContent(root, isKnownChip?)` — true when the DOM is exactly what
  `RenderEditorContent` would produce (hosts re-render otherwise: browser-injected blocks,
  dragged chip clones, stale placeholders, typed / broken tokens).
- `SourceOffsetOfPoint`, `PlaceCaretAtSourceOffset`, `GetSourceSelection` — DOM caret ⇄ source
  offsets (UTF-16 code units, chips are atomic).
- `BuildEditorChipElement`, `IsEditorChip`, `ClosestEditorChip`, `IsOpenInNewTabGesture`.

```ts
import { RenderEditorContent, SerializeEditorNodes } from '@memberjunction/inline-links-core';

const tokens = RenderEditorContent(surface, storedText, token => myView(token), true);
surface.addEventListener('input', () => save(SerializeEditorNodes(surface)));
```

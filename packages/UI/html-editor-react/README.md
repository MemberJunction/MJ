# @memberjunction/html-editor-react

Pure `L1R` React wrapper (`<MJHtmlEditor />`) over `@memberjunction/html-editor-core/dom` `MJHtmlEditorController`.

- Zero MemberJunction runtime dependencies (`L1R`).
- Shares the exact same `MJHtmlEditorController` and `@memberjunction/html-editor-core/styles.css` stylesheet as `@memberjunction/ng-html-editor` (`L1A`).
- Strict PascalCase props, echo-safe controlled `Value`, cancelable `OnBeforePaste` / `OnAfterPaste`, and `forwardRef` imperative handle (`GetHTML`, `SetHTML`, `Focus`, `Blur`, `OpenLinkEditor`, `Engine`, `Controller`).

## Usage

```tsx
import '@memberjunction/html-editor-core/styles.css';
import { MJHtmlEditor } from '@memberjunction/html-editor-react';

export function Composer() {
  const [html, setHtml] = useState('<div>Hello world</div>');
  return (
    <MJHtmlEditor
      Value={html}
      Placeholder="Write your message…"
      OnContentChange={(e) => setHtml(e.Html)}
    />
  );
}
```

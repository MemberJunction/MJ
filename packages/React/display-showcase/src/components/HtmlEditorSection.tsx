import { useRef, useState } from 'react';
import { MJHtmlEditor, type MJHtmlEditorHandle } from '@memberjunction/html-editor-react';

const SAMPLE_HTML =
  '<h2>MemberJunction L1 HTML Editor</h2><div>Single-source-of-truth <b>MJHtmlEditorController</b> mounted in <i>React</i> and <i>Angular</i>.</div>';

/**
 * Standalone interactive L1R `<MJHtmlEditor />` showcase section.
 * Works immediately without requiring an MJAPI connection, displays live serialized HTML,
 * and follows the showcase's Light/Dark `--mj-*` theme toggle.
 */
export function HtmlEditorSection() {
  const editorRef = useRef<MJHtmlEditorHandle | null>(null);
  const [html, setHtml] = useState<string>('');
  const [selectionPath, setSelectionPath] = useState<string>('');
  const [canUndo, setCanUndo] = useState<boolean>(false);
  const [canRedo, setCanRedo] = useState<boolean>(false);
  const [showToolbar, setShowToolbar] = useState<boolean>(true);
  const [readOnly, setReadOnly] = useState<boolean>(false);
  const [disabled, setDisabled] = useState<boolean>(false);

  const handleLoadSample = () => {
    setHtml(SAMPLE_HTML);
  };

  const handleClear = () => {
    setHtml('');
  };

  return (
    <section
      className="showcase-html-editor-section"
      aria-label="HTML Editor L1/L1R Showcase"
      data-testid="html-editor-section"
    >
      <div className="showcase-stage-summary">
        <div className="showcase-html-editor-heading">
          <strong>HTML Editor</strong>
          <span>
            Pure L1 <code>MJHtmlEditorController</code> mounted via L1R <code>&lt;MJHtmlEditor /&gt;</code> · Zero MJAPI required
          </span>
        </div>

        <div className="showcase-header-actions">
          <span className="showcase-badge" data-testid="html-editor-path-badge">
            Path: {selectionPath || 'ROOT'}
          </span>
          <span
            className="showcase-badge"
            data-tone={canUndo ? 'success' : undefined}
            data-testid="html-editor-undo-badge"
          >
            Undo: {canUndo ? 'ready' : 'empty'} · Redo: {canRedo ? 'ready' : 'empty'}
          </span>
        </div>
      </div>

      <div className="showcase-html-editor-controls">
        <label className="showcase-checkbox-label">
          <input
            type="checkbox"
            checked={showToolbar}
            onChange={(e) => setShowToolbar(e.target.checked)}
            data-testid="html-editor-toggle-toolbar"
          />
          Show Toolbar
        </label>
        <label className="showcase-checkbox-label">
          <input
            type="checkbox"
            checked={readOnly}
            onChange={(e) => setReadOnly(e.target.checked)}
            data-testid="html-editor-toggle-readonly"
          />
          ReadOnly
        </label>
        <label className="showcase-checkbox-label">
          <input
            type="checkbox"
            checked={disabled}
            onChange={(e) => setDisabled(e.target.checked)}
            data-testid="html-editor-toggle-disabled"
          />
          Disabled
        </label>
        <button
          type="button"
          className="showcase-btn showcase-btn-sm"
          onClick={handleLoadSample}
          data-testid="html-editor-load-sample-btn"
        >
          Load Sample
        </button>
        <button
          type="button"
          className="showcase-btn showcase-btn-sm"
          onClick={handleClear}
          data-testid="html-editor-clear-btn"
        >
          Clear
        </button>
      </div>

      <div className="showcase-html-editor-grid">
        <div className="showcase-html-editor-pane">
          <MJHtmlEditor
            ref={editorRef}
            TestId="showcase-html-editor"
            Value={html}
            ShowToolbar={showToolbar}
            ReadOnly={readOnly}
            Disabled={disabled}
            Placeholder="Type rich HTML content here, use toolbar buttons or Cmd/Ctrl+K to add links…"
            AriaLabel="Showcase HTML Editor"
            MinHeight="14rem"
            MaxHeight="28rem"
            OnContentChange={(event) => setHtml(event.Html)}
            OnPathChange={(event) => setSelectionPath(event.Path)}
            OnUndoStateChange={(event) => {
              setCanUndo(event.CanUndo);
              setCanRedo(event.CanRedo);
            }}
          />
        </div>

        <div className="showcase-html-editor-preview-card">
          <div className="showcase-html-editor-preview-header">
            <strong>Live Serialized HTML Source</strong>
            <span>{html.length} chars</span>
          </div>
          <pre
            className="showcase-code-block showcase-html-editor-source"
            data-testid="html-editor-source-preview"
          >
            {html || '(empty)'}
          </pre>
        </div>
      </div>
    </section>
  );
}

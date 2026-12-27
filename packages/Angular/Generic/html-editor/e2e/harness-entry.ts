/**
 * Browser entry for the Playwright tier. esbuild bundles this (with DOMPurify) into
 * `e2e/.harness/engine.bundle.js`; the specs reach the engine through `window.MJHtmlEditor`.
 * Checked in so it is type-checked and greppable, unlike a generated string.
 */
import { DiffHtml, HtmlEditorEngine } from '@memberjunction/html-editor-core/dom';
import { ROUND_TRIP_FIXTURES } from '../../../../UI/html-editor-core/src/dom/__tests__/fixtures/round-trip-fixtures';

export interface HtmlEditorHarness {
    HtmlEditorEngine: typeof HtmlEditorEngine;
    DiffHtml: typeof DiffHtml;
    ROUND_TRIP_FIXTURES: typeof ROUND_TRIP_FIXTURES;
}

declare global {
    interface Window {
        MJHtmlEditor: HtmlEditorHarness;
        engine: HtmlEditorEngine;
    }
}

window.MJHtmlEditor = { HtmlEditorEngine, DiffHtml, ROUND_TRIP_FIXTURES };

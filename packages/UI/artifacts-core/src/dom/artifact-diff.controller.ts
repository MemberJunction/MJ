/**
 * Vanilla DOM L1 Artifact Version Diff controller (`MJArtifactDiffController`).
 * Renders unified or split line diffs plus optional structural summaries for Docs, Sheets, and Slides.
 */

import {
    ComputeArtifactTextDiff,
    ComputeSlideDeckDiff,
    ComputeWorkbookDiff,
    type ArtifactUnifiedDiffSummary,
} from '../diff/artifact-diff.js';

export type ArtifactDiffViewMode = 'unified' | 'split';
export type ArtifactDiffDomainKind = 'text' | 'doc' | 'sheet' | 'slide-deck';

export interface MJArtifactDiffControllerOptions {
    BaseContent?: string;
    TargetContent?: string;
    BaseLabel?: string;
    TargetLabel?: string;
    DomainKind?: ArtifactDiffDomainKind;
    ViewMode?: ArtifactDiffViewMode;
    AriaLabel?: string;
}

/**
 * Framework-free L1 Vanilla DOM diff viewer for artifact versions.
 */
export class MJArtifactDiffController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private options: MJArtifactDiffControllerOptions;
    private viewMode: ArtifactDiffViewMode = 'unified';
    private lastSummary: ArtifactUnifiedDiffSummary | null = null;
    private destroyed = false;

    constructor(options: MJArtifactDiffControllerOptions = {}) {
        this.options = { ...options };
        this.viewMode = options.ViewMode ?? 'unified';
    }

    public get Summary(): ArtifactUnifiedDiffSummary | null {
        return this.lastSummary;
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJArtifactDiffController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-art-diff';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJArtifactDiffViewer');
        root.setAttribute('role', 'region');
        root.setAttribute('aria-label', this.options.AriaLabel ?? 'Artifact version diff');
        this.rootEl = root;

        host.textContent = '';
        host.appendChild(root);
        this.render();
    }

    public Update(nextOptions: Partial<MJArtifactDiffControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        this.options = { ...this.options, ...nextOptions };
        if (nextOptions.ViewMode) {
            this.viewMode = nextOptions.ViewMode;
        }
        if (this.rootEl) {
            this.rootEl.setAttribute('aria-label', this.options.AriaLabel ?? 'Artifact version diff');
            this.render();
        }
    }

    public SetViewMode(mode: ArtifactDiffViewMode): void {
        this.viewMode = mode;
        this.render();
    }

    public Destroy(): void {
        this.unmountInternal();
        this.destroyed = true;
    }

    private render(): void {
        const root = this.rootEl;
        if (!root) {
            return;
        }
        const doc = root.ownerDocument;
        root.textContent = '';

        const baseContent = this.options.BaseContent ?? '';
        const targetContent = this.options.TargetContent ?? '';
        const summary = ComputeArtifactTextDiff(baseContent, targetContent);
        this.lastSummary = summary;

        // Header bar
        const header = doc.createElement('div');
        header.className = 'mj-art-diff-header';

        const stats = doc.createElement('div');
        stats.className = 'mj-art-diff-stats';
        const title = doc.createElement('strong');
        title.textContent = `${this.options.BaseLabel ?? 'Base'} → ${this.options.TargetLabel ?? 'Target'}`;
        const addPill = doc.createElement('span');
        addPill.className = 'mj-art-diff-pill mj-art-diff-pill--added';
        addPill.textContent = `+${summary.AddedLines}`;
        const delPill = doc.createElement('span');
        delPill.className = 'mj-art-diff-pill mj-art-diff-pill--removed';
        delPill.textContent = `-${summary.RemovedLines}`;
        stats.append(title, addPill, delPill);

        const toggles = doc.createElement('div');
        toggles.className = 'mj-art-diff-toggles';
        const unifiedBtn = doc.createElement('button');
        unifiedBtn.type = 'button';
        unifiedBtn.className = `mj-art-btn mj-art-btn--sm${this.viewMode === 'unified' ? ' mj-art-btn--primary' : ''}`;
        unifiedBtn.setAttribute('aria-pressed', this.viewMode === 'unified' ? 'true' : 'false');
        unifiedBtn.textContent = 'Unified';
        unifiedBtn.addEventListener('click', () => this.SetViewMode('unified'));

        const splitBtn = doc.createElement('button');
        splitBtn.type = 'button';
        splitBtn.className = `mj-art-btn mj-art-btn--sm${this.viewMode === 'split' ? ' mj-art-btn--primary' : ''}`;
        splitBtn.setAttribute('aria-pressed', this.viewMode === 'split' ? 'true' : 'false');
        splitBtn.textContent = 'Split';
        splitBtn.addEventListener('click', () => this.SetViewMode('split'));

        toggles.append(unifiedBtn, splitBtn);
        header.append(stats, toggles);
        root.appendChild(header);

        // Domain structural summary when comparing Slide Decks or Spreadsheets
        if (this.options.DomainKind === 'slide-deck') {
            const slideDiffs = ComputeSlideDeckDiff(baseContent, targetContent).filter((d) => d.Status !== 'unchanged');
            if (slideDiffs.length > 0) {
                const strip = doc.createElement('div');
                strip.className = 'mj-art-diff-structural';
                for (const d of slideDiffs) {
                    const chip = doc.createElement('span');
                    chip.className = `mj-art-diff-pill mj-art-diff-pill--${d.Status}`;
                    chip.textContent = `${d.Title}: ${d.Summary}`;
                    strip.appendChild(chip);
                }
                root.appendChild(strip);
            }
        } else if (this.options.DomainKind === 'sheet') {
            const cellDiffs = ComputeWorkbookDiff(baseContent, targetContent);
            if (cellDiffs.length > 0) {
                const strip = doc.createElement('div');
                strip.className = 'mj-art-diff-structural';
                for (const d of cellDiffs.slice(0, 12)) {
                    const chip = doc.createElement('span');
                    chip.className = `mj-art-diff-pill mj-art-diff-pill--${d.Status}`;
                    chip.textContent = `${d.SheetName}!${d.Address}: ${d.OldValue || '∅'} → ${d.NewValue || '∅'}`;
                    strip.appendChild(chip);
                }
                root.appendChild(strip);
            }
        }

        if (summary.IsIdentical) {
            const identical = doc.createElement('p');
            identical.className = 'mj-art-diff-empty';
            identical.textContent = 'No differences between these versions.';
            root.appendChild(identical);
            return;
        }

        const body = doc.createElement('div');
        body.className = 'mj-art-diff-body';
        if (this.viewMode === 'unified') {
            body.appendChild(this.buildUnifiedTable(doc, summary));
        } else {
            body.appendChild(this.buildSplitTable(doc, summary));
        }
        root.appendChild(body);
    }

    private buildUnifiedTable(doc: Document, summary: ArtifactUnifiedDiffSummary): HTMLTableElement {
        const table = doc.createElement('table');
        table.className = 'mj-art-diff-table';
        const tbody = doc.createElement('tbody');
        for (const line of summary.LineDiff.Lines) {
            const tr = doc.createElement('tr');
            tr.className = `mj-art-diff-row mj-art-diff-row--${line.Type}`;

            const oldTd = doc.createElement('td');
            oldTd.className = 'mj-art-diff-ln';
            oldTd.textContent = line.OldLineNumber !== null ? String(line.OldLineNumber) : '';

            const newTd = doc.createElement('td');
            newTd.className = 'mj-art-diff-ln';
            newTd.textContent = line.NewLineNumber !== null ? String(line.NewLineNumber) : '';

            const signTd = doc.createElement('td');
            signTd.className = 'mj-art-diff-sign';
            signTd.textContent = line.Type === 'added' ? '+' : line.Type === 'removed' ? '−' : ' ';

            const codeTd = doc.createElement('td');
            codeTd.className = 'mj-art-diff-code';
            codeTd.textContent = line.Content;

            tr.append(oldTd, newTd, signTd, codeTd);
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        return table;
    }

    private buildSplitTable(doc: Document, summary: ArtifactUnifiedDiffSummary): HTMLTableElement {
        const table = doc.createElement('table');
        table.className = 'mj-art-diff-table mj-art-diff-table--split';
        const tbody = doc.createElement('tbody');
        for (const row of summary.SplitRows) {
            const tr = doc.createElement('tr');
            tr.className = `mj-art-diff-row mj-art-diff-row--${row.Kind}`;

            const lNum = doc.createElement('td');
            lNum.className = 'mj-art-diff-ln';
            lNum.textContent = row.LeftLineNumber !== null ? String(row.LeftLineNumber) : '';

            const lCode = doc.createElement('td');
            lCode.className = 'mj-art-diff-code mj-art-diff-code--left';
            lCode.textContent = row.LeftText ?? '';

            const rNum = doc.createElement('td');
            rNum.className = 'mj-art-diff-ln';
            rNum.textContent = row.RightLineNumber !== null ? String(row.RightLineNumber) : '';

            const rCode = doc.createElement('td');
            rCode.className = 'mj-art-diff-code mj-art-diff-code--right';
            rCode.textContent = row.RightText ?? '';

            tr.append(lNum, lCode, rNum, rCode);
            tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        return table;
    }

    private unmountInternal(): void {
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
    }
}

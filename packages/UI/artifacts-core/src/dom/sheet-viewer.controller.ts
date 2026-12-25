/**
 * Vanilla DOM L1 MJ Sheets Viewer & Interactive Formula Editor controller (`MJSheetViewerController`).
 *
 * Renders multi-tab workbooks with a live formula bar, sticky column/row headers, merged cells,
 * keyboard arrow navigation, inline formula editing with instant L0 recalculation, and a docked
 * live-embed strip for charts/live-tables/artifacts — zero Angular or React dependencies.
 */

import {
    AfterCellEditEventArgs,
    AfterSheetSelectEventArgs,
    ArtifactEmbedOpenRequestedEventArgs,
    BeforeCellEditEventArgs,
    BeforeSheetSelectEventArgs,
} from '../events.js';
import { EvaluateWorkbookFormulas, SetWorkbookCellInput } from '../sheets/formula-evaluator.js';
import {
    BuildWorksheetGridProjection,
    FormatCellAddress,
    ParseCellAddress,
    ParseWorkbookContent,
    type ArtifactWorkbookModel,
    type ArtifactWorksheetModel,
    type WorksheetGridProjection,
} from '../sheets/sheet-model.js';
import { MountArtifactEmbedSlot, type ArtifactEmbedDomRenderer } from './embed-fallback.js';

let nextSheetViewerInstanceId = 0;

export interface MJSheetViewerControllerOptions {
    Content?: string | Partial<ArtifactWorkbookModel>;
    Title?: string;
    ReadOnly?: boolean;
    AriaLabel?: string;
    ActiveSheetID?: string;
    OnRenderEmbedSlot?: ArtifactEmbedDomRenderer;
    OnBeforeSheetSelect?: (args: BeforeSheetSelectEventArgs) => void;
    OnAfterSheetSelect?: (args: AfterSheetSelectEventArgs) => void;
    OnBeforeCellEdit?: (args: BeforeCellEditEventArgs) => void;
    OnAfterCellEdit?: (args: AfterCellEditEventArgs) => void;
    OnWorkbookChange?: (workbook: ArtifactWorkbookModel) => void;
    OnEmbedOpenRequested?: (args: ArtifactEmbedOpenRequestedEventArgs) => void;
}

/**
 * Framework-free L1 Vanilla DOM spreadsheet viewer and formula editor for MJ Sheets.
 */
export class MJSheetViewerController {
    private host: HTMLElement | null = null;
    private rootEl: HTMLDivElement | null = null;
    private options: MJSheetViewerControllerOptions;
    private workbook: ArtifactWorkbookModel;
    private activeSheetId: string;
    private lastIncomingActiveSheetId: string | undefined;
    private lastContentKey = '';
    private lastOptionsKey = '';
    private readonly instanceId = ++nextSheetViewerInstanceId;
    private selectedAddress = 'A1';
    private embedCleanups: Array<() => void> = [];
    private destroyed = false;

    constructor(options: MJSheetViewerControllerOptions = {}) {
        this.options = { ...options };
        this.workbook = EvaluateWorkbookFormulas(
            ParseWorkbookContent(options.Content ?? '', options.Title ?? 'Untitled Workbook'),
        );
        this.lastIncomingActiveSheetId = options.ActiveSheetID;
        this.activeSheetId = options.ActiveSheetID ?? this.workbook.ActiveSheetID;
        this.lastContentKey = serializeSheetContentKey(options.Content);
        this.lastOptionsKey = this.computeOptionsKey();
    }

    public get Workbook(): ArtifactWorkbookModel {
        return this.workbook;
    }

    public get ActiveSheetID(): string {
        return this.activeSheetId;
    }

    public get SelectedAddress(): string {
        return this.selectedAddress;
    }

    public get RootElement(): HTMLDivElement | null {
        return this.rootEl;
    }

    public get IsDestroyed(): boolean {
        return this.destroyed;
    }

    public Mount(host: HTMLElement): void {
        if (this.destroyed) {
            throw new Error('Cannot mount a destroyed MJSheetViewerController.');
        }
        this.unmountInternal();
        this.host = host;

        const doc = host.ownerDocument;
        const root = doc.createElement('div');
        root.className = 'mj-art-sheet';
        root.setAttribute('data-mj-ui-layer', 'L1');
        root.setAttribute('data-mj-ui-name', 'MJSheetViewer');
        root.setAttribute('role', 'region');
        root.setAttribute('aria-label', this.options.AriaLabel ?? this.workbook.Title);
        this.rootEl = root;

        host.textContent = '';
        host.appendChild(root);
        this.render();
    }

    public Update(nextOptions: Partial<MJSheetViewerControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        const prevRenderer = this.options.OnRenderEmbedSlot;
        this.options = { ...this.options, ...nextOptions };

        const nextContentKey =
            nextOptions.Content !== undefined ? serializeSheetContentKey(nextOptions.Content) : this.lastContentKey;
        const contentChanged = nextContentKey !== this.lastContentKey;
        const activeSheetPropChanged =
            nextOptions.ActiveSheetID !== undefined && nextOptions.ActiveSheetID !== this.lastIncomingActiveSheetId;
        const nextOptionsKey = this.computeOptionsKey();
        const optionsChanged = nextOptionsKey !== this.lastOptionsKey;
        const rendererChanged = nextOptions.OnRenderEmbedSlot !== undefined && nextOptions.OnRenderEmbedSlot !== prevRenderer;

        if (!contentChanged && !activeSheetPropChanged && !optionsChanged && !rendererChanged) {
            return;
        }

        if (contentChanged) {
            this.lastContentKey = nextContentKey;
            this.workbook = EvaluateWorkbookFormulas(
                ParseWorkbookContent(this.options.Content ?? '', this.options.Title ?? 'Untitled Workbook'),
            );
            this.activeSheetId = nextOptions.ActiveSheetID ?? this.workbook.ActiveSheetID;
            this.selectedAddress = 'A1';
        }
        if (activeSheetPropChanged) {
            this.lastIncomingActiveSheetId = nextOptions.ActiveSheetID;
            if (nextOptions.ActiveSheetID && nextOptions.ActiveSheetID !== this.activeSheetId) {
                this.activeSheetId = nextOptions.ActiveSheetID;
                this.selectedAddress = 'A1';
            }
        }
        this.lastOptionsKey = nextOptionsKey;

        if (this.rootEl) {
            this.rootEl.setAttribute('aria-label', this.options.AriaLabel ?? this.workbook.Title);
            this.render();
        }
    }

    private computeOptionsKey(): string {
        return JSON.stringify({
            Title: this.options.Title ?? '',
            ReadOnly: Boolean(this.options.ReadOnly),
            AriaLabel: this.options.AriaLabel ?? '',
        });
    }

    public SelectSheet(sheetId: string): boolean {
        const nextSheet = this.workbook.Worksheets.find((s) => s.SheetID === sheetId);
        if (!nextSheet || nextSheet.SheetID === this.activeSheetId) {
            return false;
        }
        const before = new BeforeSheetSelectEventArgs(this.activeSheetId, nextSheet.SheetID, nextSheet.Name);
        this.options.OnBeforeSheetSelect?.(before);
        if (before.Cancel) {
            return false;
        }
        this.activeSheetId = nextSheet.SheetID;
        this.selectedAddress = 'A1';
        this.render();
        this.options.OnAfterSheetSelect?.(new AfterSheetSelectEventArgs(nextSheet.SheetID, nextSheet.Name));
        return true;
    }

    public CommitCellEdit(address: string, nextInput: string): boolean {
        if (this.options.ReadOnly) {
            return false;
        }
        const sheet = this.getActiveSheet();
        const upper = address.trim().toUpperCase();
        const prevCell = sheet.Cells[upper];
        const prevInput = prevCell?.Formula ?? (prevCell?.Value !== undefined && prevCell?.Value !== null ? String(prevCell.Value) : '');

        const before = new BeforeCellEditEventArgs(sheet.SheetID, upper, prevInput, nextInput);
        this.options.OnBeforeCellEdit?.(before);
        if (before.Cancel) {
            return false;
        }

        this.workbook = SetWorkbookCellInput(this.workbook, sheet.SheetID, upper, nextInput);
        this.selectedAddress = upper;
        this.render();

        const updatedSheet = this.getActiveSheet();
        const updatedCell = updatedSheet.Cells[upper];
        const computedDisplay = updatedCell?.DisplayValue ?? String(updatedCell?.ComputedValue ?? updatedCell?.Value ?? '');
        this.options.OnWorkbookChange?.(this.workbook);
        this.options.OnAfterCellEdit?.(new AfterCellEditEventArgs(sheet.SheetID, upper, nextInput, computedDisplay));
        return true;
    }

    public Destroy(): void {
        this.unmountInternal();
        this.destroyed = true;
    }

    private getActiveSheet(): ArtifactWorksheetModel {
        return (
            this.workbook.Worksheets.find((s) => s.SheetID === this.activeSheetId) ??
            this.workbook.Worksheets[0]
        );
    }

    private render(restoreFocus?: 'cell' | 'formula'): void {
        const root = this.rootEl;
        if (!root) {
            return;
        }
        const doc = root.ownerDocument;
        const activeEl = doc.activeElement as HTMLElement | null;
        const inferredFocus: 'cell' | 'formula' | null =
            restoreFocus ??
            (activeEl && root.contains(activeEl)
                ? activeEl.classList.contains('mj-art-formula-input')
                    ? 'formula'
                    : activeEl.hasAttribute('data-cell-address')
                      ? 'cell'
                      : null
                : null);

        this.cleanupEmbeds();
        root.textContent = '';

        const sheet = this.getActiveSheet();
        const projection = BuildWorksheetGridProjection(sheet);
        const selectedCellSpec = sheet.Cells[this.selectedAddress];
        const selectedRawInput =
            selectedCellSpec?.Formula ??
            (selectedCellSpec?.Value !== undefined && selectedCellSpec?.Value !== null
                ? String(selectedCellSpec.Value)
                : '');

        // Formula bar
        const formulaBar = doc.createElement('form');
        formulaBar.className = 'mj-art-formula-bar';
        const addrBadge = doc.createElement('span');
        addrBadge.className = 'mj-art-formula-addr';
        addrBadge.setAttribute('data-testid', 'sheet-selected-address');
        addrBadge.textContent = this.selectedAddress;

        const fxLabel = doc.createElement('label');
        fxLabel.className = 'mj-art-formula-fx';
        const inputId = `mj-sheet-fx-${this.instanceId}-${sheet.SheetID}`;
        fxLabel.htmlFor = inputId;
        fxLabel.textContent = 'fx';

        const fxInput = doc.createElement('input');
        fxInput.id = inputId;
        fxInput.type = 'text';
        fxInput.className = 'mj-art-formula-input';
        fxInput.value = selectedRawInput;
        fxInput.readOnly = Boolean(this.options.ReadOnly);
        fxInput.setAttribute('aria-label', `Formula or value for cell ${this.selectedAddress}`);

        formulaBar.append(addrBadge, fxLabel, fxInput);
        if (!this.options.ReadOnly) {
            const applyBtn = doc.createElement('button');
            applyBtn.type = 'submit';
            applyBtn.className = 'mj-art-btn mj-art-btn--sm mj-art-btn--primary';
            applyBtn.textContent = 'Apply';
            formulaBar.appendChild(applyBtn);
        }

        formulaBar.addEventListener('submit', (event) => {
            event.preventDefault();
            this.CommitCellEdit(this.selectedAddress, fxInput.value);
        });
        root.appendChild(formulaBar);

        // Spreadsheet grid
        const gridWrap = doc.createElement('div');
        gridWrap.className = 'mj-art-sheet-grid-wrap';
        const table = doc.createElement('table');
        table.className = 'mj-art-sheet-table';
        table.setAttribute('role', 'grid');
        table.setAttribute('aria-label', `${this.workbook.Title} — ${sheet.Name}`);

        const thead = doc.createElement('thead');
        const headRow = doc.createElement('tr');
        const cornerTd = doc.createElement('td');
        cornerTd.className = 'mj-art-sheet-corner';
        cornerTd.setAttribute('aria-hidden', 'true');
        headRow.appendChild(cornerTd);

        for (const colLetter of projection.ColumnLetters) {
            const th = doc.createElement('th');
            th.scope = 'col';
            th.className = 'mj-art-sheet-col-header';
            th.textContent = colLetter;
            headRow.appendChild(th);
        }
        thead.appendChild(headRow);

        const tbody = doc.createElement('tbody');
        for (const row of projection.Rows) {
            const tr = doc.createElement('tr');
            const rowTh = doc.createElement('th');
            rowTh.scope = 'row';
            rowTh.className = 'mj-art-sheet-row-header';
            rowTh.textContent = String(row.RowNumber);
            tr.appendChild(rowTh);

            for (const cell of row.Cells) {
                if (cell.IsCoveredByMerge) {
                    continue;
                }
                const td = doc.createElement('td');
                const isSelected = cell.Address === this.selectedAddress;
                td.className = `mj-art-sheet-cell${cell.IsNumeric ? ' is-numeric' : ''}${cell.ErrorMessage ? ' is-error' : ''}${isSelected ? ' is-selected' : ''}${cell.Style?.Bold ? ' is-bold' : ''}${cell.Style?.Italic ? ' is-italic' : ''}`;
                td.setAttribute('data-cell-address', cell.Address);
                td.setAttribute('aria-selected', isSelected ? 'true' : 'false');
                td.tabIndex = isSelected ? 0 : -1;
                if (cell.ColSpan > 1) td.colSpan = cell.ColSpan;
                if (cell.RowSpan > 1) td.rowSpan = cell.RowSpan;
                if (cell.Style?.Align) {
                    td.style.textAlign = cell.Style.Align;
                }
                td.textContent = cell.DisplayText;
                if (cell.Formula) {
                    td.title = cell.Formula;
                }

                td.addEventListener('click', () => {
                    if (this.selectedAddress !== cell.Address) {
                        this.selectedAddress = cell.Address;
                        this.render('cell');
                    }
                });
                td.addEventListener('keydown', (event) => {
                    this.handleCellKeydown(event, cell.Address, projection);
                });
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }

        table.append(thead, tbody);
        gridWrap.appendChild(table);
        root.appendChild(gridWrap);

        // Docked live-table / embedded artifact slots
        if (projection.EmbedSlots.length > 0) {
            const embedStrip = doc.createElement('div');
            embedStrip.className = 'mj-art-sheet-embeds';
            for (const slot of projection.EmbedSlots) {
                const cleanup = MountArtifactEmbedSlot(embedStrip, slot, {
                    HostRenderer: this.options.OnRenderEmbedSlot,
                    OnOpenRequested: (req) => {
                        this.options.OnEmbedOpenRequested?.(new ArtifactEmbedOpenRequestedEventArgs(req));
                    },
                });
                this.embedCleanups.push(cleanup);
            }
            root.appendChild(embedStrip);
        }

        // Worksheet tabs footer
        const tabsFooter = doc.createElement('div');
        tabsFooter.className = 'mj-art-sheet-tabs-bar';
        const tablist = doc.createElement('div');
        tablist.className = 'mj-art-sheet-tablist';
        tablist.setAttribute('role', 'tablist');
        tablist.setAttribute('aria-label', 'Worksheets');

        for (const ws of this.workbook.Worksheets) {
            const tab = doc.createElement('button');
            tab.type = 'button';
            tab.setAttribute('role', 'tab');
            tab.className = 'mj-art-sheet-tab';
            tab.setAttribute('aria-selected', ws.SheetID === sheet.SheetID ? 'true' : 'false');
            tab.textContent = ws.Name;
            tab.addEventListener('click', () => this.SelectSheet(ws.SheetID));
            tablist.appendChild(tab);
        }

        const meta = doc.createElement('span');
        meta.className = 'mj-art-sheet-meta';
        meta.textContent = `${this.workbook.Worksheets.length} sheet${this.workbook.Worksheets.length === 1 ? '' : 's'} · ${Object.keys(sheet.Cells).length} populated cells`;

        tabsFooter.append(tablist, meta);
        root.appendChild(tabsFooter);

        if (inferredFocus === 'cell') {
            root.querySelector<HTMLElement>(`[data-cell-address="${this.selectedAddress}"]`)?.focus();
        } else if (inferredFocus === 'formula') {
            fxInput.focus();
        }
    }

    private handleCellKeydown(event: KeyboardEvent, address: string, projection: WorksheetGridProjection): void {
        const parsed = ParseCellAddress(address);
        if (!parsed) return;
        const currentCell = projection.Rows[parsed.RowNumber - 1]?.Cells[parsed.ColIndex];
        let dRow = 0;
        let dCol = 0;

        switch (event.key) {
            case 'ArrowUp':
                dRow = -1;
                break;
            case 'ArrowDown':
                dRow = currentCell?.RowSpan ?? 1;
                break;
            case 'ArrowLeft':
                dCol = -1;
                break;
            case 'ArrowRight':
                dCol = currentCell?.ColSpan ?? 1;
                break;
            default:
                return;
        }
        event.preventDefault();

        // Navigate cleanly into or past merged regions using MergeOwnerByAddress (M15):
        // e.g. A3 -> Right enters merge B2:C3 landing on B2; C2 -> Up enters A1:H1 landing on A1.
        let row = Math.max(1, Math.min(projection.RowCount, parsed.RowNumber + dRow));
        let col = Math.max(0, Math.min(projection.ColCount - 1, parsed.ColIndex + dCol));
        const stepR = dRow === 0 ? 0 : dRow > 0 ? 1 : -1;
        const stepC = dCol === 0 ? 0 : dCol > 0 ? 1 : -1;
        while (row >= 1 && row <= projection.RowCount && col >= 0 && col < projection.ColCount) {
            const candidateAddr = FormatCellAddress(col, row);
            const candidate = projection.Rows[row - 1]?.Cells[col];
            const resolvedAddr =
                candidate?.IsCoveredByMerge
                    ? projection.MergeOwnerByAddress.get(candidateAddr) ?? candidateAddr
                    : candidateAddr;
            if (resolvedAddr !== this.selectedAddress) {
                this.selectedAddress = resolvedAddr;
                this.render('cell');
                return;
            }
            const nextR = row + stepR;
            const nextC = col + stepC;
            if (nextR < 1 || nextR > projection.RowCount || nextC < 0 || nextC >= projection.ColCount) {
                break;
            }
            row = nextR;
            col = nextC;
        }
    }

    private cleanupEmbeds(): void {
        while (this.embedCleanups.length > 0) {
            const fn = this.embedCleanups.pop();
            try {
                fn?.();
            } catch {
                // Isolate throwing embed cleanup so remaining cleanups & re-renders always finish (M13)
            }
        }
    }

    private unmountInternal(): void {
        this.cleanupEmbeds();
        if (this.host) {
            this.host.textContent = '';
        }
        this.host = null;
        this.rootEl = null;
    }
}

function serializeSheetContentKey(content: string | Partial<ArtifactWorkbookModel> | undefined): string {
    if (content === undefined) return '';
    if (typeof content === 'string') return `s:${content}`;
    try {
        return `o:${JSON.stringify(content)}`;
    } catch {
        return `o:${String(content)}`;
    }
}

import { ParseDocumentWhiteboard } from './document-whiteboard.js';
import type { DocumentBlockExecutionResult, DocumentBlockSpec } from './document-blocks.js';
import { DocumentBlockSourceFingerprint } from './document-binding.js';
import {
    NormalizeProtectedDiagramLeafType,
    ProjectDiagramForFreeze,
    WORKFLOW_CANONICAL_PAGE_ID,
} from '../diagram/project-for-freeze.js';
import { ColumnIndexToLetter, MAX_IMPORT_WORKBOOK_CELLS, ParseRangeAddress, type SpreadsheetEngine, type WorkbookSpec, type WorksheetSpec } from '../sheets/spreadsheet-engine.js';

type Table = Pick<DocumentBlockExecutionResult, 'Columns' | 'Rows' | 'ArtifactChartType'>;

function rangeTable(engine: SpreadsheetEngine, workbook: WorkbookSpec, sheet: WorksheetSpec, range: string): Table {
    const bounds = ParseRangeAddress(range, sheet.Rows.length, sheet.Columns.length);
    if (!bounds || (bounds.endRow - bounds.startRow + 1) * (bounds.endCol - bounds.startCol + 1) > MAX_IMPORT_WORKBOOK_CELLS) {
        throw new Error('Invalid or oversized embedded spreadsheet range.');
    }
    const grid = engine.ReadRange(workbook, sheet.SheetID, range);
    const columns = grid[0].map((_, index) => {
        const name = ColumnIndexToLetter(bounds.startCol + index);
        return { Name: name, DisplayName: name };
    });
    return {
        Columns: columns,
        Rows: grid.map(row => Object.fromEntries(row.map((cell, i) => [columns[i].Name, cell.ComputedValue ?? cell.RawValue]))),
    };
}

/** Use a detached workbook. Never send a whole workbook (including nested snapshot payloads) to a range or chart writer. */
function detachedWorkbook(engine: SpreadsheetEngine, parsed: WorkbookSpec): WorkbookSpec {
    if (parsed.Worksheets.some(ws => Object.values(ws.Cells).some(cell => cell.AccessDenied))) {
        throw new Error('Access denied in embedded workbook.');
    }
    return engine.CloneWorkbookWithoutViewerScopedData(parsed);
}

function workbookTable(engine: SpreadsheetEngine, spec: DocumentBlockSpec, workbook: WorkbookSpec): Table {
    const sheet = engine.GetWorksheet(workbook, spec.SheetID || workbook.ActiveSheetID);
    if (!sheet) throw new Error('Embedded worksheet unavailable.');
    if (spec.SheetChartID) {
        const chart = sheet.Charts.find(item => item.ChartID === spec.SheetChartID);
        const data = chart && engine.ExtractChartDataset(workbook, sheet.SheetID, chart.ChartID, undefined, { SkipEvaluate: true });
        if (!data) throw new Error('Embedded chart unavailable.');
        return { Columns: data.Columns, Rows: data.Rows, ArtifactChartType: data.ChartType };
    }
    if (spec.SheetRange) return rangeTable(engine, workbook, sheet, spec.SheetRange);
    // Keep a complete workbook sparse even when the last populated cell is very distant.
    const sheets = spec.SheetID ? [sheet] : workbook.Worksheets;
    return {
        Columns: ['Worksheet', 'Address', 'Value'].map(Name => ({ Name, DisplayName: Name })),
        Rows: sheets.flatMap(ws => Object.values(ws.Cells).map(cell => ({
            Worksheet: ws.Name, Address: cell.Address, Value: cell.ComputedValue ?? cell.RawValue,
        }))),
    };
}

const nativeWorkbookOptions = { SkipEvaluate: true, RequireNativeWorkbook: true };

function isInlineWorkbook(spec: DocumentBlockSpec): boolean {
    return spec.Mode === 'Live' && spec.Kind === 'Artifact' && spec.EmbedMode === 'Inline'
        && Boolean(spec.SheetRange || spec.SheetChartID || /sheet|excel|workbook/i.test(spec.ArtifactType ?? ''));
}

function resolveInlineProtectedDiagram(
    spec: DocumentBlockSpec,
    content: string,
    resolvedVersionId?: string | null,
): DocumentBlockExecutionResult | null {
    const leaf = NormalizeProtectedDiagramLeafType(spec.ArtifactType);
    if (!leaf || spec.Mode !== 'Live' || spec.Kind !== 'Artifact' || spec.EmbedMode !== 'Inline') {
        return null;
    }
    const base: DocumentBlockExecutionResult = {
        BlockID: spec.BlockID,
        Kind: spec.Kind,
        Mode: spec.Mode,
        Success: false,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactType: leaf,
        DescriptorFingerprint: DocumentBlockSourceFingerprint(spec),
    };
    const artifactId = spec.ArtifactID?.trim();
    if (!artifactId || !content || !content.trim()) {
        return { ...base, ErrorMessage: `Invalid or unavailable inline ${leaf} content.` };
    }
    const versionId = (resolvedVersionId ?? spec.VersionID ?? artifactId).trim();
    try {
        const scene = ProjectDiagramForFreeze(content, {
            SourceType: leaf,
            SourceArtifactID: artifactId,
            SourceVersionID: versionId,
            PageID: leaf === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : spec.PageID,
            Title: spec.Title,
        });
        return {
            ...base,
            Success: true,
            ArtifactContent: JSON.stringify(scene),
            ArtifactType: leaf,
        };
    } catch (err) {
        return {
            ...base,
            ErrorMessage: err instanceof Error ? err.message : `Invalid inline ${leaf} content or page selection.`,
        };
    }
}

function inlineResult(
    spec: DocumentBlockSpec,
    content: string,
    table?: Table,
    resolvedVersionId?: string | null,
): DocumentBlockExecutionResult {
    const base: DocumentBlockExecutionResult = {
        BlockID: spec.BlockID, Kind: spec.Kind, Mode: spec.Mode, Success: false, Columns: [], Rows: [], TotalRowCount: 0,
        ArtifactType: spec.ArtifactType, DescriptorFingerprint: DocumentBlockSourceFingerprint(spec),
    };
    if (table) return { ...base, ...table, Success: true, TotalRowCount: table.Rows.length };
    if (spec.Mode === 'Live' && spec.Kind === 'Artifact' && spec.EmbedMode === 'Inline'
        && spec.ArtifactType?.trim().toLowerCase() === 'whiteboard' && ParseDocumentWhiteboard(content)) {
        return { ...base, Success: true, ArtifactContent: content };
    }
    const protectedDiagram = resolveInlineProtectedDiagram(spec, content, resolvedVersionId);
    if (protectedDiagram) {
        return protectedDiagram;
    }
    return { ...base, ErrorMessage: 'Invalid or unavailable inline artifact content or selection.' };
}

/** Capture a live inline artifact only after the host selected a version authorized for this viewer. */
export function ResolveInlineDocumentArtifact(
    engine: SpreadsheetEngine,
    spec: DocumentBlockSpec,
    content: string,
    configuration?: string | null,
    resolvedVersionId?: string | null,
): DocumentBlockExecutionResult {
    if (!isInlineWorkbook(spec)) return inlineResult(spec, content, undefined, resolvedVersionId);
    try {
        const workbook = detachedWorkbook(engine, engine.ParseWorkbook(content, configuration, nativeWorkbookOptions));
        engine.EvaluateWorkbook(workbook);
        return inlineResult(spec, content, workbookTable(engine, spec, workbook), resolvedVersionId);
    } catch {
        return inlineResult(spec, '', undefined, resolvedVersionId);
    }
}

/** Apply the same native checks and projection while keeping server import and evaluation in the worker. */
export async function ResolveInlineDocumentArtifactIsolated(
    engine: SpreadsheetEngine,
    spec: DocumentBlockSpec,
    content: string,
    configuration?: string | null,
    resolvedVersionId?: string | null,
): Promise<DocumentBlockExecutionResult> {
    if (!isInlineWorkbook(spec)) return inlineResult(spec, content, undefined, resolvedVersionId);
    try {
        const workbook = detachedWorkbook(engine, await engine.ParseWorkbookIsolated(content, configuration, nativeWorkbookOptions));
        await engine.EvaluateWorkbookIsolated(workbook);
        return inlineResult(spec, content, workbookTable(engine, spec, workbook), resolvedVersionId);
    } catch {
        return inlineResult(spec, '', undefined, resolvedVersionId);
    }
}

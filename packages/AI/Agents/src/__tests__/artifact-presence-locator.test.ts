import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ArtifactAgentPresenceEvent,
    ExtractAgentTargetLocation,
    FormatAgentActionSummary,
    GetArtifactAgentPresenceHook,
    GetArtifactLiveContentReaderHook,
    GetArtifactLiveMutationHook,
    ResolvePresenceDomain,
    SetArtifactAgentPresenceHook,
    SetArtifactLiveContentReaderHook,
    SetArtifactLiveMutationHook,
} from '../artifact-presence-locator';
import { GovernedArtifactService } from '../GovernedArtifactService';
import { SpreadsheetEngine } from '@memberjunction/core-entities';

describe('artifact-presence-locator', () => {
    afterEach(() => {
        SetArtifactAgentPresenceHook(null);
        SetArtifactLiveContentReaderHook(null);
        SetArtifactLiveMutationHook(null);
        vi.restoreAllMocks();
    });

    it('registers and clears global hooks in the global object store', () => {
        const presenceHook = vi.fn< (e: ArtifactAgentPresenceEvent) => void >();
        const readerHook = vi.fn().mockResolvedValue({ Content: '{}' });
        const mutationHook = vi.fn().mockResolvedValue(undefined);

        SetArtifactAgentPresenceHook(presenceHook);
        SetArtifactLiveContentReaderHook(readerHook);
        SetArtifactLiveMutationHook(mutationHook);

        expect(GetArtifactAgentPresenceHook()).toBe(presenceHook);
        expect(GetArtifactLiveContentReaderHook()).toBe(readerHook);
        expect(GetArtifactLiveMutationHook()).toBe(mutationHook);

        SetArtifactAgentPresenceHook(null);
        SetArtifactLiveContentReaderHook(null);
        SetArtifactLiveMutationHook(null);

        expect(GetArtifactAgentPresenceHook()).toBeNull();
        expect(GetArtifactLiveContentReaderHook()).toBeNull();
        expect(GetArtifactLiveMutationHook()).toBeNull();
    });

    it('resolves canonical and alias artifact type names to presence domains', () => {
        expect(ResolvePresenceDomain('Excel Spreadsheet')).toBe('spreadsheet');
        expect(ResolvePresenceDomain('Spreadsheet')).toBe('spreadsheet');
        expect(ResolvePresenceDomain('Markdown Document')).toBe('document');
        expect(ResolvePresenceDomain('Presentation')).toBe('slides');
        expect(ResolvePresenceDomain('Diagram')).toBe('diagram');
        expect(ResolvePresenceDomain('Workflow')).toBe('workflow');
        expect(ResolvePresenceDomain('Whiteboard Diagram')).toBe('whiteboard');
        expect(ResolvePresenceDomain('Unknown')).toBe('generic');
    });

    it('classifies mutating domain tools via typed definitions while excluding read-only tools', () => {
        const gas = GovernedArtifactService.Instance;
        expect(gas.IsMutatingTool('upsert_live_table', 'Excel Spreadsheet')).toBe(true);
        expect(gas.IsMutatingTool('write_cells', 'Excel Spreadsheet')).toBe(true);
        expect(gas.IsMutatingTool('insert_live_block', 'Markdown Document')).toBe(true);
        expect(gas.IsMutatingTool('add_slide', 'Presentation')).toBe(true);
        expect(gas.IsMutatingTool('add_node', 'Diagram')).toBe(true);
        expect(gas.IsMutatingTool('read_range', 'Excel Spreadsheet')).toBe(false);
        expect(gas.IsMutatingTool('get_outline', 'Markdown Document')).toBe(false);
        expect(gas.IsMutatingTool('get_diagram_summary', 'Diagram')).toBe(false);
        // Fail closed for unknown tools (§4.1)
        expect(gas.IsMutatingTool('phantom_unknown_tool', 'Diagram')).toBe(true);
    });

    it('extracts spreadsheet bounding range from write_cells and upsert_live_table toolData', () => {
        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Financials', ['Revenue']);
        const wbJson = SpreadsheetEngine.Instance.SerializeWorkbook(wb);

        const cellsLocation = ExtractAgentTargetLocation(
            'write_cells',
            {
                sheet: 'Revenue',
                cells: [
                    { address: 'B2', value: 100 },
                    { address: 'D5', value: 250 },
                    { address: 'C3', value: 150 },
                ],
            },
            wbJson,
            'Excel Spreadsheet',
        );
        expect(cellsLocation).toEqual({
            Domain: 'spreadsheet',
            SheetID: wb.Worksheets[0].SheetID,
            SheetName: 'Revenue',
            Range: 'B2:D5',
        });

        const tableLocation = ExtractAgentTargetLocation(
            'upsert_live_table',
            { sheet: 'Revenue', anchorCell: 'A1' },
            wbJson,
            'Excel Spreadsheet',
            { boundingRange: 'a1:e24', sheetName: 'Revenue', sheetId: wb.Worksheets[0].SheetID },
        );
        expect(tableLocation).toEqual({
            Domain: 'spreadsheet',
            SheetID: wb.Worksheets[0].SheetID,
            SheetName: 'Revenue',
            Range: 'A1:E24',
        });

        expect(FormatAgentActionSummary('upsert_live_table', {}, tableLocation)).toBe(
            'Refreshing live query table (Revenue!A1:E24)',
        );
    });

    it('extracts slide number and slideId for Presentation decks', () => {
        const deck = JSON.stringify({
            Title: 'Q3 Review',
            Slides: [
                { SlideID: 'slide-intro', Title: 'Intro' },
                { SlideID: 'slide-kpis', Title: 'KPI Summary' },
            ],
        });

        const loc = ExtractAgentTargetLocation(
            'update_slide_region',
            { slideId: 'slide-kpis', elementId: 'chart-1' },
            deck,
            'Presentation',
        );
        expect(loc).toEqual({
            Domain: 'slides',
            SlideID: 'slide-kpis',
            SlideNumber: 2,
            ElementID: 'chart-1',
        });
        expect(FormatAgentActionSummary('update_slide_region', {}, loc)).toBe('Updating slide region (Slide 2)');
    });

    it('extracts heading/block target location for Markdown documents', () => {
        const md = '# Executive Summary\n\nOverview text\n\n## Regional Revenue\n\nDetails here\n';
        const loc = ExtractAgentTargetLocation(
            'insert_live_block',
            { heading: 'Regional Revenue', blockId: 'blk-42' },
            md,
            'Markdown Document',
        );
        expect(loc.Domain).toBe('document');
        expect(loc.SectionHeading).toBe('Regional Revenue');
        expect(loc.BlockID).toBe('blk-42');
        expect(FormatAgentActionSummary('insert_live_block', {}, loc)).toBe(
            'Linking live MJ block ("Regional Revenue")',
        );
    });

    it('classifies Slice B parity and diagram tools accurately via resolved tool definitions', () => {
        const gas = GovernedArtifactService.Instance;
        const mutatingChecks: Array<[string, string]> = [
            ['clear_range', 'Excel Spreadsheet'],
            ['move_block', 'Markdown Document'],
            ['duplicate_block', 'Markdown Document'],
            ['duplicate_slide', 'Presentation'],
            ['update_deck_metadata', 'Presentation'],
            ['format_range', 'Excel Spreadsheet'],
            ['delete_rows', 'Excel Spreadsheet'],
            ['delete_columns', 'Excel Spreadsheet'],
            ['delete_chart', 'Excel Spreadsheet'],
            ['delete_live_table', 'Excel Spreadsheet'],
            ['delete_embedded_artifact', 'Excel Spreadsheet'],
            ['set_sheet_layout', 'Excel Spreadsheet'],
            ['duplicate_sheet', 'Excel Spreadsheet'],
            ['reorder_sheets', 'Excel Spreadsheet'],
            ['propose_suggestion', 'Diagram'],
            ['review_suggestion', 'Diagram'],
            ['merge_cells', 'Excel Spreadsheet'],
            ['unmerge_cells', 'Excel Spreadsheet'],
            ['upsert_conditional_format', 'Excel Spreadsheet'],
            ['upsert_validation_rule', 'Excel Spreadsheet'],
            ['upsert_named_range', 'Excel Spreadsheet'],
        ];
        for (const [name, typeName] of mutatingChecks) {
            expect(gas.IsMutatingTool(name, typeName), `expected ${name} on ${typeName} to be mutating`).toBe(true);
        }

        const diagramLoc = ExtractAgentTargetLocation(
            'add_node',
            { pageId: 'page-1', node: { ID: 'node-triage', Position: { X: 120, Y: 240 } } },
            '{}',
            'Diagram',
        );
        expect(diagramLoc).toEqual({
            Domain: 'diagram',
            PageID: 'page-1',
            ElementKind: 'node',
            ElementID: 'node-triage',
            Point: { X: 120, Y: 240 },
        });
        expect(FormatAgentActionSummary('add_node', {}, diagramLoc)).toBe('Adding diagram node (page-1 / node:node-triage)');
    });
});

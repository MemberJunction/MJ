/**
 * Pure L0 structural diff helpers for MJ Docs, MJ Sheets, MJ Slides, and plain text.
 * Built directly over the lifted Myers `ComputeBoundedSequenceDiff` / `ComputeLineDiff` engine.
 */

import { ParseSlideDeckContent, type ArtifactSlideDeckModel } from '../slides/slide-model.js';
import { ParseWorkbookContent, type ArtifactWorkbookModel } from '../sheets/sheet-model.js';
import { ComputeBoundedSequenceDiff, ComputeLineDiff, type LineDiffResult } from './line-diff.js';

export type ArtifactDiffStatus = 'added' | 'removed' | 'modified' | 'unchanged';

export interface ArtifactWordDiffSpan {
    Kind: 'equal' | 'added' | 'removed';
    Text: string;
}

export interface ArtifactSplitDiffRow {
    Kind: ArtifactDiffStatus;
    LeftLineNumber: number | null;
    LeftText: string | null;
    RightLineNumber: number | null;
    RightText: string | null;
}

export interface ArtifactUnifiedDiffSummary {
    AddedLines: number;
    RemovedLines: number;
    UnchangedLines: number;
    IsIdentical: boolean;
    LineDiff: LineDiffResult;
    SplitRows: ArtifactSplitDiffRow[];
}

export interface ArtifactSlideDiffEntry {
    SlideID: string;
    Title: string;
    Status: ArtifactDiffStatus;
    OldSlideNumber: number | null;
    NewSlideNumber: number | null;
    Summary: string;
}

export interface ArtifactSheetCellDiffEntry {
    SheetName: string;
    Address: string;
    Status: ArtifactDiffStatus;
    OldValue: string;
    NewValue: string;
}

/** Compute word-level inline diff spans between two prose strings. */
export function ComputeWordDiff(oldText: string, newText: string): ArtifactWordDiffSpan[] {
    const oldTokens = tokenizeWords(oldText ?? '');
    const newTokens = tokenizeWords(newText ?? '');
    const ops = ComputeBoundedSequenceDiff(oldTokens, newTokens, (a, b) => a === b, (t) => t);
    const spans: ArtifactWordDiffSpan[] = [];
    for (const op of ops) {
        const kind: ArtifactWordDiffSpan['Kind'] =
            op.Kind === 'equal' ? 'equal' : op.Kind === 'insert' ? 'added' : 'removed';
        const text = op.Kind === 'insert' ? newTokens[op.NewIndex] : oldTokens[op.OldIndex];
        const prev = spans[spans.length - 1];
        if (prev && prev.Kind === kind) {
            prev.Text += text;
        } else {
            spans.push({ Kind: kind, Text: text });
        }
    }
    return spans;
}

/** Build unified & side-by-side split diff rows for any text / Markdown / JSON artifact version pair. */
export function ComputeArtifactTextDiff(baseContent: string, targetContent: string): ArtifactUnifiedDiffSummary {
    const lineDiff = ComputeLineDiff(baseContent ?? '', targetContent ?? '');
    const splitRows: ArtifactSplitDiffRow[] = [];

    let i = 0;
    while (i < lineDiff.Lines.length) {
        const current = lineDiff.Lines[i];
        if (current.Type === 'same') {
            splitRows.push({
                Kind: 'unchanged',
                LeftLineNumber: current.OldLineNumber,
                LeftText: current.Content,
                RightLineNumber: current.NewLineNumber,
                RightText: current.Content,
            });
            i += 1;
            continue;
        }
        const removed: typeof lineDiff.Lines = [];
        const added: typeof lineDiff.Lines = [];
        while (i < lineDiff.Lines.length && lineDiff.Lines[i].Type !== 'same') {
            if (lineDiff.Lines[i].Type === 'removed') removed.push(lineDiff.Lines[i]);
            else added.push(lineDiff.Lines[i]);
            i += 1;
        }
        const maxLen = Math.max(removed.length, added.length);
        for (let k = 0; k < maxLen; k += 1) {
            const left = removed[k] ?? null;
            const right = added[k] ?? null;
            splitRows.push({
                Kind: left && right ? 'modified' : right ? 'added' : 'removed',
                LeftLineNumber: left?.OldLineNumber ?? null,
                LeftText: left?.Content ?? null,
                RightLineNumber: right?.NewLineNumber ?? null,
                RightText: right?.Content ?? null,
            });
        }
    }

    return {
        AddedLines: lineDiff.AddedLines,
        RemovedLines: lineDiff.RemovedLines,
        UnchangedLines: lineDiff.UnchangedLines,
        IsIdentical: lineDiff.AddedLines === 0 && lineDiff.RemovedLines === 0,
        LineDiff: lineDiff,
        SplitRows: splitRows,
    };
}

/** Compute structural slide-by-slide diff between two MJ Slide Decks. */
export function ComputeSlideDeckDiff(
    baseDeckInput: string | ArtifactSlideDeckModel,
    targetDeckInput: string | ArtifactSlideDeckModel,
): ArtifactSlideDiffEntry[] {
    const baseDeck = typeof baseDeckInput === 'string' ? ParseSlideDeckContent(baseDeckInput) : baseDeckInput;
    const targetDeck = typeof targetDeckInput === 'string' ? ParseSlideDeckContent(targetDeckInput) : targetDeckInput;

    const baseById = new Map(baseDeck.Slides.map((s) => [s.SlideID, s]));
    const targetById = new Map(targetDeck.Slides.map((s) => [s.SlideID, s]));
    const entries: ArtifactSlideDiffEntry[] = [];

    for (const targetSlide of targetDeck.Slides) {
        const prev = baseById.get(targetSlide.SlideID);
        if (!prev) {
            entries.push({
                SlideID: targetSlide.SlideID,
                Title: targetSlide.Title,
                Status: 'added',
                OldSlideNumber: null,
                NewSlideNumber: targetSlide.SlideNumber,
                Summary: `Added ${targetSlide.Layout} slide`,
            });
            continue;
        }
        const changedFields: string[] = [];
        if (prev.Title !== targetSlide.Title) changedFields.push('title');
        if (prev.Layout !== targetSlide.Layout) changedFields.push(`layout (${prev.Layout} → ${targetSlide.Layout})`);
        if (JSON.stringify(prev.Regions) !== JSON.stringify(targetSlide.Regions)) changedFields.push('content');
        if (prev.SpeakerNotes !== targetSlide.SpeakerNotes) changedFields.push('speaker notes');

        entries.push({
            SlideID: targetSlide.SlideID,
            Title: targetSlide.Title,
            Status: changedFields.length > 0 ? 'modified' : 'unchanged',
            OldSlideNumber: prev.SlideNumber,
            NewSlideNumber: targetSlide.SlideNumber,
            Summary: changedFields.length > 0 ? `Changed ${changedFields.join(', ')}` : 'Unchanged',
        });
    }

    for (const baseSlide of baseDeck.Slides) {
        if (!targetById.has(baseSlide.SlideID)) {
            entries.push({
                SlideID: baseSlide.SlideID,
                Title: baseSlide.Title,
                Status: 'removed',
                OldSlideNumber: baseSlide.SlideNumber,
                NewSlideNumber: null,
                Summary: 'Removed slide',
            });
        }
    }

    return entries;
}

/** Compute cell-level diff between two MJ Sheets workbooks. */
export function ComputeWorkbookDiff(
    baseWbInput: string | ArtifactWorkbookModel,
    targetWbInput: string | ArtifactWorkbookModel,
): ArtifactSheetCellDiffEntry[] {
    const baseWb = typeof baseWbInput === 'string' ? ParseWorkbookContent(baseWbInput) : baseWbInput;
    const targetWb = typeof targetWbInput === 'string' ? ParseWorkbookContent(targetWbInput) : targetWbInput;

    const baseSheets = new Map(baseWb.Worksheets.map((s) => [s.Name.toLowerCase(), s]));
    const diffs: ArtifactSheetCellDiffEntry[] = [];

    for (const targetSheet of targetWb.Worksheets) {
        const baseSheet = baseSheets.get(targetSheet.Name.toLowerCase());
        const addresses = new Set<string>([
            ...Object.keys(baseSheet?.Cells ?? {}),
            ...Object.keys(targetSheet.Cells ?? {}),
        ]);
        for (const addr of Array.from(addresses).sort()) {
            const oldCell = baseSheet?.Cells[addr];
            const newCell = targetSheet.Cells[addr];
            const oldText = oldCell?.Formula ?? String(oldCell?.Value ?? '');
            const newText = newCell?.Formula ?? String(newCell?.Value ?? '');
            if (oldText === newText) continue;
            diffs.push({
                SheetName: targetSheet.Name,
                Address: addr,
                Status: !oldText ? 'added' : !newText ? 'removed' : 'modified',
                OldValue: oldText,
                NewValue: newText,
            });
        }
    }

    return diffs;
}

function tokenizeWords(input: string): string[] {
    if (!input) return [];
    return input.match(/\S+|\s+/g) ?? [];
}

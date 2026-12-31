import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, Metadata, type IMetadataProvider } from '@memberjunction/core';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import {
    DocumentOutlineReadError,
    LoadDocumentOutline,
    ReadDocumentSection,
    type DocumentOutlineSection,
} from '@memberjunction/content-pipeline-base';
import { GetGraphActionBoolean, GetGraphActionNumber, GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

/**
 * Two actions that let an agent read a long document the way a person does: look at its table of
 * contents, then open the section it needs. They are the "navigate" half of document retrieval;
 * `Search Content` (similar passages anywhere) is the other half, and an agent can use both — find a
 * passage, then read the section around it.
 *
 * Both read as the calling user (`ContextUser`), so a document or chunk the user cannot read is
 * reported as not found, and field-level security applies to every column returned.
 *
 * The outline is built from the item's Content Item Chunks: their `SegmentTitle`, `ParentChunkID`,
 * `PageNumber` and `Description` (a section summary, when the Section Summary pipeline stage wrote one).
 * Documents extracted before headings and pages were kept have a flat outline until they are
 * extracted and segmented again.
 */

/** Sections listed by Get Document Outline when the caller does not say. */
export const DEFAULT_OUTLINE_MAX_SECTIONS = 200; // A long manual's outline; beyond this an agent should read by page range
/** The most sections Get Document Outline will list. */
export const MAX_OUTLINE_SECTIONS = 1000; // Matches the graph providers' per-step cap; keeps the action's output bounded

/** Characters Read Document Section returns when the caller does not say. */
export const DEFAULT_SECTION_MAX_CHARACTERS = 8000; // About 2k tokens: one long section, small enough to leave room in an agent's context
/** The most characters Read Document Section returns in one call; read on with ContinueAfterChunkID. */
export const MAX_SECTION_CHARACTERS = 50000; // About 12k tokens: a hard ceiling so one call cannot flood an agent's context

/** The outline as returned to an agent: flat, in reading order, numbered. */
export interface OutlineSectionOutput {
    Number: number;
    SectionID: string;
    Title: string | null;
    HeadingPath: string | null;
    Depth: number;
    ParentNumber: number | null;
    StartPage: number | null;
    EndPage: number | null;
    Summary: string | null;
    Preview: string | null;
    ChunkCount: number;
}

/** Map an outline read error onto the action's result codes. */
function readErrorResult(error: DocumentOutlineReadError): ActionResultSimple {
    return { Success: false, ResultCode: error.Code, Message: error.message };
}

/** The `ContentItemID` parameter, validated; or the failure to return. */
function requireContentItemID(params: RunActionParams): { ID: string } | { Failure: ActionResultSimple } {
    const id = GetGraphActionString(params, 'ContentItemID');
    if (!id) {
        return { Failure: { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContentItemID is required.' } };
    }
    if (!IsValidUUID(id)) {
        return { Failure: { Success: false, ResultCode: 'INVALID_PARAMETER', Message: `ContentItemID '${id}' is not a valid ID.` } };
    }
    return { ID: id };
}

/** The provider this run reads through. */
function providerFor(params: RunActionParams): IMetadataProvider {
    return params.Provider ?? Metadata.Provider;
}

/** A whole number within [min, max], or the default. */
function clampedInt(params: RunActionParams, name: string, fallback: number, min: number, max: number): number {
    const value = Math.floor(GetGraphActionNumber(params, name, fallback));
    return Math.min(Math.max(value, min), max);
}

/**
 * Returns a document's outline: its sections in reading order, each with its heading path, page range,
 * summary (when written) and the opening words of its text.
 *
 * Params: `ContentItemID` (required), `IncludePreviews` (default true), `MaxSections` (default 200, at most 1000).
 * Outputs: `Outline` (array of {@link OutlineSectionOutput}), `DocumentName`, `SectionCount`, `PageCount`,
 * `HasHeadings`, `Truncated`. The message is the outline as indented text.
 */
@RegisterClass(BaseAction, 'Get Document Outline')
export class GetDocumentOutlineAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser) {
            return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContextUser is required to run Get Document Outline.' };
        }
        const item = requireContentItemID(params);
        if ('Failure' in item) {
            return item.Failure;
        }
        try {
            const loaded = await LoadDocumentOutline(providerFor(params), params.ContextUser, item.ID, {
                IncludePreviews: GetGraphActionBoolean(params, 'IncludePreviews', true),
            });
            const maxSections = clampedInt(params, 'MaxSections', DEFAULT_OUTLINE_MAX_SECTIONS, 1, MAX_OUTLINE_SECTIONS);
            const all = loaded.Outline.Sections;
            const sections = ToOutlineOutput(all.slice(0, maxSections), all);
            const truncated = all.length > maxSections;
            SetGraphActionOutput(params, 'Outline', sections);
            SetGraphActionOutput(params, 'DocumentName', loaded.Item.Name);
            SetGraphActionOutput(params, 'SectionCount', all.length);
            SetGraphActionOutput(params, 'PageCount', loaded.Outline.PageCount);
            SetGraphActionOutput(params, 'HasHeadings', loaded.Outline.HasHeadings);
            SetGraphActionOutput(params, 'Truncated', truncated);
            return { Success: true, ResultCode: 'SUCCESS', Message: RenderOutlineText(loaded.Item.Name, sections, all.length, truncated) };
        } catch (error) {
            if (error instanceof DocumentOutlineReadError) {
                return readErrorResult(error);
            }
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Get Document Outline failed for Content Item '${item.ID}': ${message}`);
            return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: `Get Document Outline failed: ${message}` };
        }
    }
}

/** Number each section and name its parent by number, so an agent can say "read section 7". */
export function ToOutlineOutput(sections: readonly DocumentOutlineSection[], all: readonly DocumentOutlineSection[]): OutlineSectionOutput[] {
    const numberOf = new Map(all.map((s) => [s.SectionID.toLowerCase(), s.Number]));
    return sections.map((s) => ({
        Number: s.Number,
        SectionID: s.SectionID,
        Title: s.Title,
        HeadingPath: s.HeadingPath,
        Depth: s.Depth,
        ParentNumber: s.ParentSectionID ? numberOf.get(s.ParentSectionID.toLowerCase()) ?? null : null,
        StartPage: s.StartPage,
        EndPage: s.EndPage,
        Summary: s.Summary,
        Preview: s.Preview,
        ChunkCount: s.ChunkIDs.length,
    }));
}

/** The outline as indented lines: "3. Retention (pp. 4-6) — How long records are kept." */
export function RenderOutlineText(name: string | null, sections: readonly OutlineSectionOutput[], total: number, truncated: boolean): string {
    const lines = [`Outline of '${name ?? 'Untitled document'}' (${total} section${total === 1 ? '' : 's'}):`];
    for (const s of sections) {
        const pages = s.StartPage === null ? '' : s.EndPage !== null && s.EndPage !== s.StartPage ? ` (pp. ${s.StartPage}-${s.EndPage})` : ` (p. ${s.StartPage})`;
        const about = s.Summary ?? s.Preview;
        lines.push(`${'  '.repeat(s.Depth)}${s.Number}. ${s.Title ?? '(untitled)'}${pages}${about ? ` — ${about}` : ''}`);
    }
    if (truncated) {
        lines.push(`… ${total - sections.length} more section(s). Raise MaxSections, or read by page range.`);
    }
    return lines.join('\n');
}

/**
 * Returns the text of one section (by number or section ID, from Get Document Outline) or of a page
 * range, in reading order, up to a character budget. When the budget is reached, `Truncated` is true
 * and `ContinueAfterChunkID` names where to resume: pass it back to read the rest.
 *
 * Params: `ContentItemID` (required); `Section` (a number or section ID) or `StartPage`/`EndPage`;
 * `IncludeSubsections` (default true); `MaxCharacters` (default 8000, at most 50000); `ContinueAfterChunkID`.
 * Outputs: `Text`, `SectionNumber`, `SectionTitle`, `HeadingPath`, `FirstPage`, `LastPage`, `Chunks`
 * (`ChunkID`, `PageNumber`, `Title` for citing), `Truncated`, `ContinueAfterChunkID`.
 */
@RegisterClass(BaseAction, 'Read Document Section')
export class ReadDocumentSectionAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser) {
            return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContextUser is required to run Read Document Section.' };
        }
        const item = requireContentItemID(params);
        if ('Failure' in item) {
            return item.Failure;
        }
        const section = GetGraphActionString(params, 'Section');
        const startPage = pageParam(params, 'StartPage');
        const endPage = pageParam(params, 'EndPage');
        if (section === undefined && startPage === undefined && endPage === undefined) {
            return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'Name a Section (its number or ID from Get Document Outline), or a page range with StartPage and EndPage.' };
        }
        if (startPage !== undefined && endPage !== undefined && endPage < startPage) {
            return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: `EndPage (${endPage}) is before StartPage (${startPage}).` };
        }
        const continueAfter = GetGraphActionString(params, 'ContinueAfterChunkID');
        try {
            const result = await ReadDocumentSection(providerFor(params), params.ContextUser, {
                ContentItemID: item.ID,
                Section: section === undefined ? undefined : /^\d+$/.test(section) ? Number(section) : section,
                StartPage: startPage,
                EndPage: endPage,
                IncludeSubsections: GetGraphActionBoolean(params, 'IncludeSubsections', true),
                MaxCharacters: clampedInt(params, 'MaxCharacters', DEFAULT_SECTION_MAX_CHARACTERS, 1, MAX_SECTION_CHARACTERS),
                StartAfterChunkID: continueAfter,
            });
            const pages = result.Chunks.map((c) => c.PageNumber).filter((p): p is number => p !== null);
            SetGraphActionOutput(params, 'Text', result.Text);
            SetGraphActionOutput(params, 'SectionNumber', result.Section?.Number ?? null);
            SetGraphActionOutput(params, 'SectionTitle', result.Section?.Title ?? null);
            SetGraphActionOutput(params, 'HeadingPath', result.Section?.HeadingPath ?? null);
            SetGraphActionOutput(params, 'FirstPage', pages.length ? Math.min(...pages) : null);
            SetGraphActionOutput(params, 'LastPage', pages.length ? Math.max(...pages) : null);
            SetGraphActionOutput(params, 'Chunks', result.Chunks.map((c) => ({ ChunkID: c.ChunkID, PageNumber: c.PageNumber, Title: c.Title })));
            SetGraphActionOutput(params, 'Truncated', result.Truncated);
            SetGraphActionOutput(params, 'ContinueAfterChunkID', result.LastChunkID);
            if (result.Chunks.length === 0) {
                return { Success: true, ResultCode: 'NO_TEXT', Message: 'Nothing to read there: the section or page range has no text, or you have already read to its end.' };
            }
            const more = result.Truncated ? `\n\n[More follows. Call again with ContinueAfterChunkID = ${result.LastChunkID}.]` : '';
            return { Success: true, ResultCode: 'SUCCESS', Message: `${result.Text}${more}` };
        } catch (error) {
            if (error instanceof DocumentOutlineReadError) {
                return readErrorResult(error);
            }
            const message = error instanceof Error ? error.message : String(error);
            LogError(`Read Document Section failed for Content Item '${item.ID}': ${message}`);
            return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: `Read Document Section failed: ${message}` };
        }
    }
}

/** A positive page number parameter, or undefined when absent or not a page number. */
function pageParam(params: RunActionParams, name: string): number | undefined {
    const value = GetGraphActionNumber(params, name, NaN);
    return Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** Tree-shaking anchor for the document outline actions. */
export function LoadDocumentOutlineActions(): void {
    void GetDocumentOutlineAction;
    void ReadDocumentSectionAction;
}

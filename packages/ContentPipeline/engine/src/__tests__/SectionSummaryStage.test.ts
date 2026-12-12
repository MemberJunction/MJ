/**
 * @fileoverview SectionSummaryStage: which chunks it summarizes, what it hands the model, and where the
 * summary goes. The database read is stubbed at `RunView.FromMetadataProvider`; the model is an
 * injected {@link ISectionSummarizer}.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import { OutlineChunkRow, StageContext, WorkingRecord, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { DEFAULT_MIN_SECTION_CHARACTERS, SectionSummaryStage } from '../stages/SectionSummaryStage.js';
import { CleanSectionSummary, ISectionSummarizer, SectionSummaryRequest, SectionSummaryResult } from '../ManagedPromptSectionSummarizer.js';

const ITEM = 'AAAAAAAA-0000-0000-0000-000000000001';
const C1 = 'AAAAAAAA-0000-0000-0000-0000000000C1';
const C2 = 'AAAAAAAA-0000-0000-0000-0000000000C2';
const C3 = 'AAAAAAAA-0000-0000-0000-0000000000C3';
const LONG = 'Retention rules apply to every member record. '.repeat(20);

function context(overrides: Partial<StageContext> = {}): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {} as never,
        Configuration: {},
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
        ...overrides,
    };
}

function chunkRecord(id: string, description?: string): WorkingRecord {
    const record = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `u/${id}`, id));
    record.SetExtension('Pipeline', 'contentItemID', ITEM);
    if (description) {
        record.SetExtension('Pipeline', 'description', description);
    }
    return record;
}

function row(id: string, sequence: number, title: string | null, text: string, page: number | null, parent: string | null = null): OutlineChunkRow {
    return { ID: id, Sequence: sequence, SegmentTitle: title, ParentChunkID: parent, PageNumber: page, Description: null, Text: text };
}

/** Stub the one RunViews call the stage makes. Returns the spy so tests can count reads. */
function stubReads(rows: OutlineChunkRow[], name = 'Member Handbook') {
    const runViews = vi.fn().mockResolvedValue([
        { Success: true, Results: [{ Name: name }] },
        { Success: true, Results: rows },
    ]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);
    return runViews;
}

class RecordingSummarizer implements ISectionSummarizer {
    public readonly Requests: SectionSummaryRequest[] = [];
    constructor(private readonly reply: SectionSummaryResult = { Summary: 'How long member records are kept.', PromptRunID: 'RUN-1' }) {}
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        this.Requests.push(request);
        return this.reply;
    }
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('which chunks are summarized', () => {
    it('summarizes a section on its first chunk, reading the whole section', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 4), row(C2, 2, 'Retention', 'More rules.', 5), row(C3, 3, 'Appeals', LONG, 6)]);
        const summarizer = new RecordingSummarizer();
        const record = chunkRecord(C1);
        const outcome = await new SectionSummaryStage(summarizer).Run(record, context());

        expect(outcome.Status).toBe('Complete');
        expect(summarizer.Requests).toHaveLength(1);
        expect(summarizer.Requests[0].SectionText).toContain('More rules.');
        expect(summarizer.Requests[0].PageRange).toBe('4-5');
        expect(summarizer.Requests[0].DocumentName).toBe('Member Handbook');
        expect(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns')).toEqual({ Description: 'How long member records are kept.' });
        expect(record.GetExtension('SectionSummary', 'promptRunID')).toBe('RUN-1');
    });

    it('skips a chunk that continues a section', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 4), row(C2, 2, 'Retention', LONG, 5)]);
        const summarizer = new RecordingSummarizer();
        const outcome = await new SectionSummaryStage(summarizer).Run(chunkRecord(C2), context());
        expect(outcome.Status).toBe('Skipped');
        expect(outcome.Message).toContain('continues a section');
        expect(summarizer.Requests).toHaveLength(0);
    });

    it('skips a chunk that already has a summary, without reading anything', async () => {
        const reads = stubReads([]);
        const outcome = await new SectionSummaryStage(new RecordingSummarizer()).Run(chunkRecord(C1, 'Already done.'), context());
        expect(outcome.Status).toBe('Skipped');
        expect(reads).not.toHaveBeenCalled();
    });

    it('skips a document with no headings', async () => {
        stubReads([row(C1, 1, null, LONG, 1), row(C2, 2, null, LONG, 2)]);
        const outcome = await new SectionSummaryStage(new RecordingSummarizer()).Run(chunkRecord(C1), context());
        expect(outcome.Status).toBe('Skipped');
        expect(outcome.Message).toContain('no headings');
    });

    it('skips a section shorter than the minimum, and honours a configured minimum', async () => {
        stubReads([row(C1, 1, 'Scope', 'Short.', 1), row(C2, 2, 'Other', LONG, 2)]);
        const summarizer = new RecordingSummarizer();
        const skipped = await new SectionSummaryStage(summarizer).Run(chunkRecord(C1), context());
        expect(skipped.Status).toBe('Skipped');
        expect(skipped.Message).toContain(String(DEFAULT_MIN_SECTION_CHARACTERS));

        stubReads([row(C1, 1, 'Scope', 'Short.', 1), row(C2, 2, 'Other', LONG, 2)]);
        const done = await new SectionSummaryStage(summarizer).Run(chunkRecord(C1), context({ Configuration: { SectionSummaries: { MinSectionCharacters: 0 } } }));
        expect(done.Status).toBe('Complete');
    });
});

describe('what the model is given', () => {
    it('passes the full heading path and caps the text', async () => {
        stubReads([row(C1, 1, 'Policies', LONG, 1), row(C2, 2, 'Retention', LONG, 2, C1)]);
        const summarizer = new RecordingSummarizer();
        await new SectionSummaryStage(summarizer).Run(chunkRecord(C2), context({ Configuration: { MaxInputCharacters: 100, MaxWords: 25 } }));
        expect(summarizer.Requests[0].HeadingPath).toBe('Policies > Retention');
        expect(summarizer.Requests[0].SectionText.length).toBe(100);
        expect(summarizer.Requests[0].MaxWords).toBe(25);
    });

    it('reads an item once per run, however many of its chunks are in the page', async () => {
        const reads = stubReads([row(C1, 1, 'A', LONG, 1), row(C2, 2, 'B', LONG, 2), row(C3, 3, 'C', LONG, 3)]);
        const stage = new SectionSummaryStage(new RecordingSummarizer());
        const ctx = context();
        await Promise.all([C1, C2, C3].map((id) => stage.Run(chunkRecord(id), ctx)));
        expect(reads).toHaveBeenCalledTimes(1);
    });
});

describe('outcomes that write nothing', () => {
    it('writes nothing when the model finds nothing to summarize', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 1)]);
        const record = chunkRecord(C1);
        const outcome = await new SectionSummaryStage(new RecordingSummarizer({ Summary: null, PromptRunID: 'RUN-2' })).Run(record, context());
        expect(outcome.Status).toBe('Skipped');
        expect(record.GetExtension('Pipeline', 'columns')).toBeUndefined();
    });

    it('calls no model in a dry run', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 1)]);
        const summarizer = new RecordingSummarizer();
        const outcome = await new SectionSummaryStage(summarizer).Run(chunkRecord(C1), context({ IsTest: true }));
        expect(outcome.Status).toBe('Complete');
        expect(summarizer.Requests).toHaveLength(0);
    });

    it('fails loudly when the chunks cannot be read', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: vi.fn().mockResolvedValue([{ Success: false, ErrorMessage: 'denied' }, { Success: true, Results: [] }]),
        } as never);
        await expect(new SectionSummaryStage(new RecordingSummarizer()).Run(chunkRecord(C1), context())).rejects.toThrow(/denied/);
    });
});

describe('CleanSectionSummary', () => {
    it('strips quotes and emphasis and collapses whitespace', () => {
        expect(CleanSectionSummary('"Explains **how long**\n records are kept."')).toBe('Explains how long records are kept.');
    });

    it('turns NONE and empty replies into null', () => {
        expect(CleanSectionSummary(' none ')).toBeNull();
        expect(CleanSectionSummary('   ')).toBeNull();
    });
});

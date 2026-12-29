/**
 * @fileoverview SectionSummaryStage, opt-in SegmentStage handoff, pluggable BaseSectionSummarizer
 * resolution, and WorkingRecordCommitter handling of SummaryStatus / LastSummarizedAt.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { LoadContentSegmenters } from '@memberjunction/ai-segmentation';
import {
    BaseSectionSummarizer,
    DEFAULT_MIN_SECTION_CHARACTERS,
    FatalStageError,
    OutlineChunkRow,
    SectionSummaryRequest,
    SectionSummaryResult,
    StageContext,
    TransientStageError,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { ContentSourceConfigurationResolver } from '../ContentSourceConfigurationResolver.js';
import { CleanSectionSummary, MANAGED_PROMPT_SECTION_SUMMARIZER, ManagedPromptSectionSummarizer } from '../ManagedPromptSectionSummarizer.js';
import { SectionSummaryStage } from '../stages/SectionSummaryStage.js';
import { SegmentStage } from '../stages/SegmentStage.js';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';

LoadContentSegmenters();

const ITEM = 'AAAAAAAA-0000-0000-0000-000000000001';
const C1 = 'AAAAAAAA-0000-0000-0000-0000000000C1';
const C2 = 'AAAAAAAA-0000-0000-0000-0000000000C2';
const C3 = 'AAAAAAAA-0000-0000-0000-0000000000C3';
const LONG = 'Retention rules apply to every member record. '.repeat(20);

const customRequests: SectionSummaryRequest[] = [];

@RegisterClass(BaseSectionSummarizer, 'CustomTestSummarizer')
class CustomTestSummarizer extends BaseSectionSummarizer {
    public readonly Key = 'CustomTestSummarizer';
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        customRequests.push(request);
        return {
            Summary: `Custom summary for ${request.HeadingPath}`,
            PromptRunID: 'CUSTOM-RUN-1',
            Extensions: { mode: 'custom' },
        };
    }
}
void CustomTestSummarizer;

class RecordingSummarizer extends BaseSectionSummarizer {
    public readonly Key = 'RecordingTest';
    public readonly Requests: SectionSummaryRequest[] = [];
    constructor(private readonly reply: SectionSummaryResult = { Summary: 'How long member records are kept.', PromptRunID: 'RUN-1' }) {
        super();
    }
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        this.Requests.push(request);
        return this.reply;
    }
}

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
function stubReads(rows: OutlineChunkRow[], name = 'Member Handbook', contentSourceID: string | null = null) {
    const runViews = vi.fn().mockResolvedValue([
        { Success: true, Results: [{ Name: name, ContentSourceID: contentSourceID }] },
        { Success: true, Results: rows },
    ]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as never);
    return runViews;
}

beforeEach(() => {
    vi.restoreAllMocks();
    customRequests.length = 0;
});

describe('stage contract and driver registration', () => {
    it('declares SummaryStatus as its StatusField and registers ManagedPrompt as the default BaseSectionSummarizer', () => {
        const stage = new SectionSummaryStage();
        expect(stage.Entity).toBe('Content Item Chunk');
        expect(stage.StatusField).toBe('SummaryStatus');

        const resolved = BaseSectionSummarizer.Resolve(MANAGED_PROMPT_SECTION_SUMMARIZER);
        expect(resolved).toBeInstanceOf(ManagedPromptSectionSummarizer);
        expect(resolved?.Key).toBe(MANAGED_PROMPT_SECTION_SUMMARIZER);
    });

    it('resolves a custom BaseSectionSummarizer from configuration and forwards PromptName and AIConfigurationID', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 4)]);
        const record = chunkRecord(C1);
        const outcome = await new SectionSummaryStage().Run(
            record,
            context({
                Configuration: {
                    SectionSummaries: {
                        SummarizerKey: 'CustomTestSummarizer',
                        PromptName: 'Custom Summary Prompt',
                        AIConfigurationID: '22222222-2222-2222-2222-222222222222',
                    },
                },
            }),
        );

        expect(outcome.Status).toBe('Complete');
        expect(customRequests).toHaveLength(1);
        expect(customRequests[0].PromptName).toBe('Custom Summary Prompt');
        expect(customRequests[0].AIConfigurationID).toBe('22222222-2222-2222-2222-222222222222');
        expect(record.GetExtension('SectionSummary', 'summarizerKey')).toBe('CustomTestSummarizer');
        expect(record.GetExtension('SectionSummary.CustomTestSummarizer', 'mode')).toBe('custom');
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        expect(cols?.Description).toBe('Custom summary for Retention');
        expect(cols?.LastSummarizedAt).toBeInstanceOf(Date);
    });

    it('throws FatalStageError when configured SummarizerKey is not registered', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 4)]);
        await expect(
            new SectionSummaryStage().Run(
                chunkRecord(C1),
                context({ Configuration: { SectionSummaries: { SummarizerKey: 'MissingSummarizer' } } }),
            ),
        ).rejects.toThrow(FatalStageError);
    });
});

describe('which chunks are summarized', () => {
    it('summarizes a section on its first chunk, reading the whole section and stamping LastSummarizedAt', async () => {
        stubReads([row(C1, 1, 'Retention', LONG, 4), row(C2, 2, 'Retention', 'More rules.', 5), row(C3, 3, 'Appeals', LONG, 6)]);
        const summarizer = new RecordingSummarizer();
        const record = chunkRecord(C1);
        const outcome = await new SectionSummaryStage(summarizer).Run(record, context());

        expect(outcome.Status).toBe('Complete');
        expect(summarizer.Requests).toHaveLength(1);
        expect(summarizer.Requests[0].SectionText).toContain('More rules.');
        expect(summarizer.Requests[0].PageRange).toBe('4-5');
        expect(summarizer.Requests[0].DocumentName).toBe('Member Handbook');
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        expect(cols?.Description).toBe('How long member records are kept.');
        expect(cols?.LastSummarizedAt).toBeInstanceOf(Date);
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

    it('logs and throws TransientStageError when source configuration resolution fails', async () => {
        const SOURCE_ID = 'BBBBBBBB-0000-0000-0000-000000000001';
        stubReads([row(C1, 1, 'Retention', LONG, 1)], 'Member Handbook', SOURCE_ID);
        vi.spyOn(ContentSourceConfigurationResolver.prototype, 'Resolve').mockRejectedValue(new Error('transient db outage'));
        const errors: string[] = [];
        const ctx = context({
            Log: { Info: () => {}, Warning: () => {}, Error: (msg: string) => { errors.push(msg); } },
        });
        await expect(new SectionSummaryStage(new RecordingSummarizer()).Run(chunkRecord(C1), ctx)).rejects.toThrow(TransientStageError);
        expect(errors.some((e) => e.includes('transient db outage'))).toBe(true);
    });
});

describe('SegmentStage opt-in handoff to SectionSummary', () => {
    const markdownDoc = 'Cover blurb before headings.\n\n# Policies\nAll members follow policies.\n\n## Retention\nKeep records for 24 months.';

    it('leaves SummaryStatus unset by default when SectionSummaries.Enabled is not true', async () => {
        const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/doc', ITEM));
        item.Propose('Text', markdownDoc, 8, 'Extract');
        const outcome = await new SegmentStage().Run(item, context());
        expect(outcome.Status).toBe('Complete');
        expect(item.Children.length).toBeGreaterThanOrEqual(2);
        for (const chunk of item.Children) {
            const cols = chunk.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
            expect(cols.SummaryStatus).toBeUndefined();
            expect(chunk.GetExtension('Pipeline', 'summaryStatus')).toBeUndefined();
        }
    });

    it('sets SummaryStatus = Pending on headed chunks only when SectionSummaries.Enabled is true', async () => {
        const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/doc', ITEM));
        item.Propose('Text', markdownDoc, 8, 'Extract');
        const outcome = await new SegmentStage().Run(
            item,
            context({ Configuration: { SectionSummaries: { Enabled: true } } }),
        );
        expect(outcome.Status).toBe('Complete');
        const headed = item.Children.filter((c) => Boolean(c.GetExtension<string>('Pipeline', 'segmentTitle')));
        const untitled = item.Children.filter((c) => !c.GetExtension<string>('Pipeline', 'segmentTitle'));
        expect(headed.length).toBeGreaterThanOrEqual(2);
        for (const chunk of headed) {
            expect(chunk.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.SummaryStatus).toBe('Pending');
            expect(chunk.GetExtension('Pipeline', 'summaryStatus')).toBe('Pending');
        }
        for (const chunk of untitled) {
            expect(chunk.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.SummaryStatus).toBeUndefined();
        }
    });

    it('does not treat # comment lines in code, config, or plain text files as Markdown headings', async () => {
        const pythonScript = '#!/usr/bin/env python3\n# Configure worker pool\ndef run():\n    return 1\n\n# Shutdown handler\ndef stop():\n    return 0\n';
        for (const mimeType of ['text/x-python', 'application/x-yaml', 'text/plain']) {
            const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/file-${mimeType}`, ITEM));
            item.Propose('Text', pythonScript, 8, 'Extract');
            item.SetExtension('Pipeline', 'mimeType', mimeType);
            const outcome = await new SegmentStage().Run(
                item,
                context({ Configuration: { SectionSummaries: { Enabled: true } } }),
            );
            expect(outcome.Status).toBe('Complete');
            expect(item.Children.every((c) => !c.GetExtension<string>('Pipeline', 'segmentTitle'))).toBe(true);
            expect(item.Children.every((c) => c.GetExtension('Pipeline', 'summaryStatus') === undefined)).toBe(true);
        }
        // Also holds when hydrated from MJ: Content Items with no Pipeline.mimeType extension (URL extension alone).
        for (const ext of ['py', 'yaml', 'txt']) {
            const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://x.test/file.${ext}`, ITEM));
            item.Propose('Text', pythonScript, 8, 'Extract');
            const outcome = await new SegmentStage().Run(
                item,
                context({ Configuration: { SectionSummaries: { Enabled: true } } }),
            );
            expect(outcome.Status).toBe('Complete');
            expect(item.Children.every((c) => !c.GetExtension<string>('Pipeline', 'segmentTitle'))).toBe(true);
            expect(item.Children.every((c) => c.GetExtension('Pipeline', 'summaryStatus') === undefined)).toBe(true);
        }
        // JATS/BITS XML extracted by XmlExtractor emits Markdown headings and must keep its section structure.
        const xmlArticle = '# Clinical Study\n\n## Abstract\nPrimary cohort findings.\n\n## Methods\nRandomized control group.';
        for (const withExtractorKey of [true, false]) {
            const item = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/article.xml', ITEM));
            item.Propose('Text', xmlArticle, 8, 'Extract');
            if (withExtractorKey) {
                item.SetExtension('Pipeline', 'extractorKey', 'Xml');
            }
            const outcome = await new SegmentStage().Run(
                item,
                context({ Configuration: { SectionSummaries: { Enabled: true } } }),
            );
            expect(outcome.Status).toBe('Complete');
            const titles = item.Children.map((c) => c.GetExtension<string>('Pipeline', 'segmentTitle'));
            expect(titles).toEqual(['Clinical Study', 'Abstract', 'Methods']);
            expect(item.Children.every((c) => c.GetExtension('Pipeline', 'summaryStatus') === 'Pending')).toBe(true);
        }
    });
});

describe('WorkingRecordCommitter SummaryStatus semantics', () => {
    const CHUNK_FIELDS = [
        'ID', 'ContentItemID', 'Text', 'Description', 'TaggingStatus', 'EmbeddingStatus',
        'SummaryStatus', 'LastSummarizedAt', 'DeleteStatus', 'RetryCount', 'RetryAfter', 'FieldConfidence',
    ];

    function committerOver(stored: Record<string, unknown>): WorkingRecordCommitter {
        const target: Record<string, unknown> = {
            Fields: CHUNK_FIELDS.map((Name) => ({ Name })),
            InnerLoad: async () => true,
            Save: async () => true,
            NewRecord: () => {},
        };
        const entityRow = new Proxy(target, {
            get: (t, prop: string) => (prop in t ? t[prop] : stored[prop]),
            set: (t, prop: string, value: unknown) => {
                if (prop in t) {
                    t[prop] = value;
                } else {
                    stored[prop] = value;
                }
                return true;
            },
        });
        return new WorkingRecordCommitter({ GetEntityObject: async () => entityRow } as never, {} as never);
    }

    it('commits SummaryStatus, Description, and LastSummarizedAt and clears retry schedule', async () => {
        const stored: Record<string, unknown> = {
            ID: C1, SummaryStatus: 'Pending', Description: null, LastSummarizedAt: null, RetryCount: 2, RetryAfter: new Date(),
        };
        const rec = chunkRecord(C1);
        const now = new Date();
        rec.SetExtension('Pipeline', 'columns', { Description: 'Short summary.', LastSummarizedAt: now });

        const result = await committerOver(stored).Commit(rec, 'SummaryStatus', 'Complete', true);
        expect(stored.SummaryStatus).toBe('Complete');
        expect(stored.Description).toBe('Short summary.');
        expect(stored.LastSummarizedAt).toBe(now);
        expect(stored.RetryCount).toBe(0);
        expect(stored.RetryAfter).toBeNull();
        expect(result.ColumnsWritten).toEqual(expect.arrayContaining(['Description', 'LastSummarizedAt', 'SummaryStatus']));
    });

    it('leaves SummaryStatus NULL on opted-out chunks when completion signal runs', async () => {
        const stored: Record<string, unknown> = {
            ID: C1, TaggingStatus: 'Pending', EmbeddingStatus: 'Pending', SummaryStatus: null,
        };
        const rec = chunkRecord(C1);
        rec.MarkComplete();

        await committerOver(stored).Commit(rec, 'TaggingStatus', 'Complete', true);
        expect(stored.EmbeddingStatus).toBe('Skipped');
        expect(stored.SummaryStatus).toBeNull();
    });

    it('blocks custom Columns from overwriting SummaryStatus or LastSummarizedAt', async () => {
        const stored: Record<string, unknown> = { ID: C1, SummaryStatus: null };
        const rec = chunkRecord(C1);
        rec.SetExtension('Pipeline', 'customColumns', { SummaryStatus: 'Complete' });
        await expect(committerOver(stored).Commit(rec, 'EmbeddingStatus', 'Complete', true)).rejects.toThrow(/owned by the pipeline framework/);
    });
});

describe('CleanSectionSummary', () => {
    it('strips quotes and emphasis and collapses whitespace', () => {
        expect(CleanSectionSummary('"Explains **how long**\n records are kept."')).toBe('Explains how long records are kept.');
        expect(CleanSectionSummary("   '''Nested quotes'''   ")).toBe('Nested quotes');
    });

    it('turns NONE and empty replies into null', () => {
        expect(CleanSectionSummary(' none ')).toBeNull();
        expect(CleanSectionSummary('   ')).toBeNull();
    });
});

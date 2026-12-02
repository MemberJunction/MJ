/**
 * @fileoverview A `Lookup` field in both directions ({@link LookupNames}): the committer's name → ID, and the hydrator's
 * ID → name for an entity whose view has no joined name column (an IS-A extension of Content Items).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { LookupNames } from '../LookupNames.js';
import { WorkingRecordHydrator } from '../WorkingRecordHydrator.js';

const FILE_TYPES = [
    { ID: 'FT-HTML', Name: 'HTML', FileExtension: '.html' },
    { ID: 'FT-DOCX', Name: 'Word Document', FileExtension: '.docx' },
];
const CONTENT_TYPES = [{ ID: 'CT-STD', Name: 'Standard' }];

let config: ReturnType<typeof vi.fn>;
let fileTypes: typeof FILE_TYPES;

beforeEach(() => {
    fileTypes = [...FILE_TYPES];
    config = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockImplementation(config as never);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'ContentFileTypes', 'get').mockImplementation(() => fileTypes as never);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'ContentTypes', 'get').mockReturnValue(CONTENT_TYPES as never);
});

afterEach(() => vi.restoreAllMocks());

const names = () => new LookupNames({} as never, {} as never);

describe('LookupNames: a name to its ID (the committer)', () => {
    it('matches a name without regard to case, and a file type by its extension with or without the dot', async () => {
        expect(await names().ID('MJ: Content File Types', 'html')).toBe('FT-HTML');
        expect(await names().ID('MJ: Content File Types', 'docx')).toBe('FT-DOCX');
        expect(await names().ID('MJ: Content File Types', '.DOCX')).toBe('FT-DOCX');
        expect(await names().ID('MJ: Content File Types', 'Word Document')).toBe('FT-DOCX');
        expect(await names().ID('MJ: Content Types', 'standard')).toBe('CT-STD');
    });

    it('refreshes the cache once on a miss, so a row created since it loaded is found', async () => {
        config.mockImplementation(async (force: boolean) => {
            if (force) fileTypes = [...FILE_TYPES, { ID: 'FT-VTT', Name: 'VTT', FileExtension: '.vtt' }];
        });
        expect(await names().ID('MJ: Content File Types', 'vtt')).toBe('FT-VTT');
        expect(config).toHaveBeenCalledWith(true, expect.anything(), expect.anything());
    });

    it('refreshes at most once per instance, however many values miss', async () => {
        const lookups = names();
        for (const value of ['nope-1', 'nope-2', 'nope-3']) {
            expect(await lookups.ID('MJ: Content File Types', value)).toBeNull();
        }
        expect(await lookups.Name('MJ: Content Types', 'CT-GONE')).toBeNull();
        expect(config.mock.calls.filter(([force]) => force === true)).toHaveLength(1);
    });

    it("prefers a row's name over another row's alias, whatever their order", async () => {
        // An earlier row whose extension is 'html', and a later row actually NAMED 'html'.
        fileTypes = [{ ID: 'FT-WEB', Name: 'Web Page', FileExtension: '.html' }, { ID: 'FT-NAMED', Name: 'html', FileExtension: null as never }];
        expect(await names().ID('MJ: Content File Types', 'html')).toBe('FT-NAMED');
        expect(await names().ID('MJ: Content File Types', '.html')).toBe('FT-NAMED');
    });

    it('gives null for a name nothing matches (the column is left unset)', async () => {
        expect(await names().ID('MJ: Content File Types', 'nope')).toBeNull();
        expect(await names().ID('MJ: Content File Types', '   ')).toBeNull();
    });
});

describe('LookupNames: an ID to its name (the hydrator)', () => {
    it('finds the row by ID without regard to case, and gives null for an ID nothing has', async () => {
        expect(await names().Name('MJ: Content File Types', 'ft-html')).toBe('HTML');
        expect(await names().Name('MJ: Content Types', 'CT-STD')).toBe('Standard');
        expect(await names().Name('MJ: Content Types', 'CT-GONE')).toBeNull();
    });
});

/** A loaded row exposing only the given columns, as an entity object whose view has exactly those. */
function entityRow(values: Record<string, unknown>): Record<string, unknown> {
    return { ...values, Fields: Object.keys(values).map((Name) => ({ Name })) };
}

describe("the hydrator names an IS-A extension's lookups from their IDs", () => {
    const hydrator = () => new WorkingRecordHydrator({} as never, {} as never);

    it('gives an extension row (IDs, no joined names) its file type and content type by name', async () => {
        const row = entityRow({ ID: 'I1', URL: 'https://x.test/a', ContentFileTypeID: 'FT-HTML', ContentTypeID: 'CT-STD' });
        const record = await hydrator().ResolveLookupNames(hydrator().FromEntity('Content Item', row as never), 'Content Item', row as never);
        expect(record.Get('FileType')).toBe('HTML');
        expect(record.Get('ContentType')).toBe('Standard');
    });

    it("keeps the confidence the row recorded for the field", async () => {
        const row = entityRow({
            ID: 'I1',
            URL: 'https://x.test/a',
            ContentFileTypeID: 'FT-DOCX',
            FieldConfidence: JSON.stringify({ FileType: { Score: 6, SetBy: 'Extract' } }),
        });
        const record = await hydrator().ResolveLookupNames(hydrator().FromEntity('Content Item', row as never), 'Content Item', row as never);
        expect(record.Get('FileType')).toBe('Word Document');
        expect(record.GetConfidence('FileType')).toBe(6);
    });

    it('leaves a name the view already gave, and asks the cache nothing for it', async () => {
        const row = entityRow({ ID: 'I1', URL: 'https://x.test/a', ContentFileType: 'HTML', ContentFileTypeID: 'FT-DOCX' });
        const record = await hydrator().ResolveLookupNames(hydrator().FromEntity('Content Item', row as never), 'Content Item', row as never);
        expect(record.Get('FileType')).toBe('HTML');
        expect(config).not.toHaveBeenCalled();
    });
});

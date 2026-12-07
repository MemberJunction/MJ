/**
 * The description pass reads rows, waits seconds for the LLM, then saves them. A database save sends
 * every loaded column, not only the changed ones (SQLServerDataProvider's save-delete-paths.test.ts:
 * "the executed fullSQL still passes every column"), so a row read before the wait puts back
 * whatever it held. That is how a parameter marked server-set during the wait lost the mark (#6333).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, IRunViewProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import type { MJQueryFieldEntity, MJQueryParameterEntity } from '@memberjunction/core-entities';

const { executePrompt } = vi.hoisted(() => ({ executePrompt: vi.fn() }));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: vi.fn(async () => undefined), Prompts: [{ Name: 'SQL Query Parameter Extraction', Category: 'MJ: System' }] } },
}));
vi.mock('@memberjunction/ai-prompts', () => ({ AIPromptRunner: class { ExecutePrompt = executePrompt; } }));
vi.mock('@memberjunction/ai-core-plus', () => ({ AIPromptParams: class {} }));

import { RunDescriptionPass } from '../custom/query-extraction/descriptionPass';

interface StoredParameter {
    ID: string;
    Name: string;
    Type: string;
    IsRequired: boolean;
    IsServerSet: boolean;
    Description: string | null;
    DetectionMethod?: MJQueryParameterEntity['DetectionMethod'];
}

interface StoredField {
    ID: string;
    Name: string;
    SQLFullType: string;
    SourceEntityField: string | null;
    SourceObjectName: string | null;
    IsComputed: boolean;
    Description: string | null;
    DetectionMethod?: MJQueryFieldEntity['DetectionMethod'];
}

/** A row as a read returns it: a copy, and a Save() that writes every column it holds. */
function loadedRow<T extends Record<string, unknown>>(stored: T): T & { Save(): Promise<boolean> } {
    const row = { ...stored };
    return Object.assign(row, {
        Save: async (): Promise<boolean> => {
            Object.assign(stored, { ...row });
            delete (stored as { Save?: unknown }).Save;
            return true;
        },
    });
}

/** A provider over stored parameters and fields. Reads return rows matching empty descriptions and (unless disabled) the SQL Manual exclusion filter. */
function providerOver(
    stored: StoredParameter,
    fields: StoredField[] = [],
    capturedFilters: string[] = [],
    options?: { ignoreSqlManualFilter?: boolean },
): IMetadataProvider & IRunViewProvider {
    const matches = (row: { Description: string | null; DetectionMethod?: string }, extraFilter?: string): boolean => {
        if (row.Description) return false;
        if (!options?.ignoreSqlManualFilter && extraFilter?.includes("DetectionMethod <> 'Manual'") && row.DetectionMethod === 'Manual') {
            return false;
        }
        return true;
    };
    const fake = {
        RunView: async (params: RunViewParams) => {
            if (params.ExtraFilter) capturedFilters.push(params.ExtraFilter);
            if (params.EntityName === 'MJ: Query Parameters') {
                return { Success: true, Results: matches(stored, params.ExtraFilter) ? [loadedRow(stored)] : [] };
            }
            if (params.EntityName === 'MJ: Query Fields') {
                return { Success: true, Results: fields.filter(f => matches(f, params.ExtraFilter)).map(f => loadedRow(f)) };
            }
            return { Success: true, Results: [] };
        },
    };
    return fake as unknown as IMetadataProvider & IRunViewProvider;
}

function chapterID(): StoredParameter {
    return { ID: 'p-1', Name: 'ChapterID', Type: 'number', IsRequired: true, IsServerSet: false, Description: null };
}

/** Runs the pass; `whileWaiting` happens during the LLM call, which then describes ChapterID. */
async function runPass(
    stored: StoredParameter,
    whileWaiting: () => void = () => undefined,
    options?: { ignoreSqlManualFilter?: boolean },
): Promise<void> {
    executePrompt.mockImplementation(async () => {
        whileWaiting();
        return { success: true, result: { parameters: [{ name: 'ChapterID', description: 'The chapter to read.' }] } };
    });
    await RunDescriptionPass({ QueryID: 'q-1', QueryName: 'Q', SQL: 'SELECT 1', Provider: providerOver(stored, [], [], options), User: {} as UserInfo });
}

describe('RunDescriptionPass', () => {
    beforeEach(() => executePrompt.mockReset());

    it('writes the description the LLM returned', async () => {
        const stored = chapterID();
        await runPass(stored);
        expect(stored.Description).toBe('The chapter to read.');
    });

    it('keeps a column changed while the LLM was answering', async () => {
        const stored = chapterID();
        await runPass(stored, () => { stored.IsServerSet = true; });
        expect(stored.IsServerSet).toBe(true);
        expect(stored.Description).toBe('The chapter to read.');
    });

    it('leaves a description written while the LLM was answering', async () => {
        const stored = chapterID();
        await runPass(stored, () => { stored.Description = 'Written by a person.'; });
        expect(stored.Description).toBe('Written by a person.');
    });

    it('skips Manual parameters and fields whose description is intentionally null', async () => {
        const stored: StoredParameter = { ...chapterID(), DetectionMethod: 'Manual' };
        const manualField: StoredField = {
            ID: 'f-1', Name: 'ID', SQLFullType: 'uniqueidentifier',
            SourceEntityField: 'ID', SourceObjectName: '__mj.vwConversations',
            IsComputed: false, Description: null, DetectionMethod: 'Manual',
        };
        const filters: string[] = [];
        await RunDescriptionPass({
            QueryID: 'q-1',
            QueryName: 'GetConversationComplete',
            SQL: 'SELECT 1',
            Provider: providerOver(stored, [manualField], filters),
            User: {} as UserInfo,
        });

        expect(executePrompt).not.toHaveBeenCalled();
        expect(stored.Description).toBeNull();
        expect(manualField.Description).toBeNull();
        expect(filters.every(f => f.includes("DetectionMethod <> 'Manual'"))).toBe(true);
    });

    it('leaves an auto-detected row alone if marked Manual while the LLM is answering', async () => {
        const stored: StoredParameter = { ...chapterID(), DetectionMethod: 'Parser' };
        await runPass(stored, () => { stored.DetectionMethod = 'Manual'; });
        expect(stored.Description).toBeNull();
        expect(stored.DetectionMethod).toBe('Manual');

        const unfilteredRace: StoredParameter = { ...chapterID(), DetectionMethod: 'Parser' };
        await runPass(unfilteredRace, () => { unfilteredRace.DetectionMethod = 'Manual'; }, { ignoreSqlManualFilter: true });
        expect(unfilteredRace.Description).toBeNull();
        expect(unfilteredRace.DetectionMethod).toBe('Manual');
    });
});

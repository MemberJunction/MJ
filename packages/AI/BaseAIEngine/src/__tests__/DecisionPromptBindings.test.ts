/**
 * Guards the model bindings of the two decision prompts in `metadata/prompts`. `Calibrated Decision`
 * may only bind models that carry calibrations for the uses that ask it: a model without them would
 * silently switch those features off.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import type { AIModelConfiguration } from '@memberjunction/ai';

const METADATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../metadata');
const AI_MODELS_DIR = resolve(METADATA_DIR, 'ai-models');

interface PromptRecord {
    fields: Record<string, string | number>;
    relatedEntities: { 'MJ: AI Prompt Models': Array<{ fields: { ModelID: string; VendorID: string; Priority: number } }> };
}
interface ModelRecord {
    fields: { Name: string; ModelConfiguration?: AIModelConfiguration };
}

const readJSON = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const prompt = (file: string): PromptRecord => readJSON<PromptRecord[]>(resolve(METADATA_DIR, 'prompts', file))[0];
const bindings = (record: PromptRecord) =>
    record.relatedEntities['MJ: AI Prompt Models']
        .map(r => ({
            Model: r.fields.ModelID.replace('@lookup:MJ: AI Models.Name=', ''),
            Vendor: r.fields.VendorID.replace('@lookup:MJ: AI Vendors.Name=', ''),
            Priority: r.fields.Priority,
        }))
        .sort((a, b) => b.Priority - a.Priority);

const defaultPrompt = prompt('.default-decision-prompt.json');
const calibratedPrompt = prompt('.calibrated-decision-prompt.json');
const models = readdirSync(AI_MODELS_DIR)
    .filter(f => f.startsWith('.') && f.endsWith('.json') && f !== '.mj-sync.json')
    .flatMap(f => readJSON<ModelRecord[]>(resolve(AI_MODELS_DIR, f)));
const fitsOf = (model: string): string[] =>
    (models.find(m => m.fields.Name === model)?.fields.ModelConfiguration?.Decision?.Calibrations ?? []).map(c => `${c.Use}/${c.Question}`);

const JEV = { Model: 'Jev', Vendor: 'OpenRouter', Priority: 10 };
const LLM = { Model: 'LLM Decision', Vendor: 'MemberJunction', Priority: 5 };

describe('decision prompt bindings', () => {
    it('Default Decision binds Gemini Decision 2 on Google first, then Jev and LLM Decision', () => {
        expect(bindings(defaultPrompt)).toEqual([{ Model: 'Gemini Decision 2', Vendor: 'Google', Priority: 20 }, JEV, LLM]);
    });

    it('Calibrated Decision binds exactly Jev and LLM Decision', () => {
        expect(bindings(calibratedPrompt)).toEqual([JEV, LLM]);
    });

    it('both prompts share their template, type, strategy and category', () => {
        for (const field of ['TemplateText', 'TypeID', 'AIModelTypeID', 'SelectionStrategy', 'CategoryID']) {
            expect(calibratedPrompt.fields[field]).toBe(defaultPrompt.fields[field]);
        }
    });

    it('every model on Calibrated Decision carries the fits for the uses that ask it', () => {
        for (const { Model } of bindings(calibratedPrompt)) {
            expect(
                fitsOf(Model),
                `${Model}: bind a model to Calibrated Decision only after its fits for these uses are in its ModelConfiguration.Decision.Calibrations`,
            ).toEqual(expect.arrayContaining(['conversation-routing/continues', 'agent-discovery/agent', 'agent-discovery/anyApplies', 'duplicate-detection/duplicate']));
        }
        // The memory note gate is fitted for Jev only: LLM Decision has none by design (see memory-note-gate.ts).
        expect(fitsOf('Jev')).toContain('memory-note-gate/note');
    });
});

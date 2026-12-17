import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ResolveGeminiLiveProfile } from '../geminiLiveProfiles';

interface CatalogModel {
    fields: { Name: string; IsActive: boolean; PowerRank: number; AIModelTypeID: string };
    relatedEntities?: {
        'MJ: AI Model Vendors'?: { fields: { APIName: string; DriverClass: string; Status: string } }[];
    };
}

function catalog(file: string): CatalogModel[] {
    const path = new URL('../../../../../../metadata/ai-models/' + file, import.meta.url);
    return JSON.parse(readFileSync(path, 'utf8'));
}

describe('Gemini Live 1 voice selection', () => {
    const models = catalog('.gemini-live-models.json');

    it('prefers Live 1 over Gemini 4 Live and keeps Duplex below both for automatic voice calls', () => {
        const previous = catalog('.ai-models.json').filter(row => row.fields.Name === 'Gemini 4 Live');
        const candidates = [...models, ...previous].map(row => row.fields).filter(fields =>
            fields.IsActive && fields.AIModelTypeID === '@lookup:MJ: AI Model Types.Name=Realtime'
        );
        const ranks = new Map(candidates.map(row => [row.Name, row.PowerRank]));
        const priorRank = ranks.get('Gemini 4 Live');
        if (priorRank === undefined) throw new Error('Gemini 4 Live is missing from the active realtime catalog');
        expect(ranks.get('Gemini Live 1')).toBeGreaterThan(priorRank);
        expect(ranks.get('Gemini Live Duplex 1')).toBeLessThan(priorRank);
    });

    it.each([
        ['Gemini Live 1', 'gemini-live-1', false],
        ['Gemini Live Duplex 1', 'gemini-live-duplex-1', true],
    ] as const)('routes %s to the matching Google transport and capabilities', (name, apiName, duplex) => {
        const model = models.find(row => row.fields.Name === name);
        const vendor = model?.relatedEntities?.['MJ: AI Model Vendors']?.find(row => row.fields.Status === 'Active');
        expect(vendor?.fields).toMatchObject({ APIName: apiName, DriverClass: 'GeminiRealtime' });
        const profile = ResolveGeminiLiveProfile(apiName, 'developer');
        expect(Boolean(profile.UsesDuplexInteractions)).toBe(duplex);
        expect(profile.SupportsAvatarOutput).toBe(false);
        const config = { ModelConfiguration: { Realtime: {
            IdleSignal: profile.IdleSignal, FullDuplex: duplex, Tooling: profile.Tooling,
        } } };
        expect(model?.fields).toMatchObject(config);
        expect(vendor?.fields).toMatchObject(config);
    });
});

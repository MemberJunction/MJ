import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ClassifyArtifactModality,
    HydrateArtifactEmbedSlot,
    MJArtifactSessionController,
} from '../index.js';

describe('@memberjunction/artifacts-runtime (L3)', () => {
    it('classifies MJ artifact types, driver classes, and fallback JSON payloads accurately', () => {
        expect(ClassifyArtifactModality('Presentation', 'SlideDeckArtifactViewerPlugin')).toBe('slide-deck');
        expect(ClassifyArtifactModality('Spreadsheet', 'SpreadsheetArtifactViewerPlugin')).toBe('sheet');
        expect(ClassifyArtifactModality('Whiteboard', 'WhiteboardArtifactViewerPlugin')).toBe('whiteboard');
        expect(ClassifyArtifactModality('Document', 'MarkdownArtifactViewerPlugin')).toBe('doc');
        expect(ClassifyArtifactModality('Custom', '', '{"DeckID":"d1","Slides":[]}')).toBe('slide-deck');
        expect(ClassifyArtifactModality('Custom', '', '{"WorkbookID":"w1","Worksheets":[]}')).toBe('sheet');
    });

    it('reports structured errors cleanly when hydrating missing entity metadata', async () => {
        const fakeProvider = {
            CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo,
            EntityByName: vi.fn().mockReturnValue(undefined),
        } as unknown as IMetadataProvider;

        const result = await HydrateArtifactEmbedSlot(fakeProvider, {
            BlockID: 'blk-1',
            Kind: 'EntityView',
            Title: 'Missing Entity Block',
            EntityName: 'DoesNotExist',
        });

        expect(result.Kind).toBe('error');
        if (result.Kind === 'error') {
            expect(result.ErrorMessage).toContain('DoesNotExist');
        }
    });

    it('manages zero-RxJS session subscriptions and tears down cleanly', () => {
        const fakeProvider = {
            CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo,
        } as unknown as IMetadataProvider;

        const session = new MJArtifactSessionController(fakeProvider);
        const events: boolean[] = [];
        const unsub = session.Subscribe(() => events.push(session.GetSnapshot().DiffMode));

        session.SetDiffMode(true);
        session.SetDiffMode(false);
        expect(events).toEqual([true, false]);

        unsub();
        session.SetDiffMode(true);
        expect(events).toEqual([true, false]);

        session.Destroy();
    });
});

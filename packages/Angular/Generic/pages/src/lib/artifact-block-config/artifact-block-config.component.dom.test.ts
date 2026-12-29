import { ComponentFixture } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunViewParams } from '@memberjunction/core';
import { Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text, TypeInto } from '@memberjunction/ng-test-utils';
import { CreateEmptyPageSpec } from '../page-spec-editing';
import { PageBlockEditorComponent } from '../page-block-editor/page-block-editor.component';
import type { LibraryArtifact, LibraryRendition, LibraryVersion } from './artifact-library';

const video: LibraryArtifact = { ID: '6d6f847e-e559-4ff7-b5fd-9317b790c273', Name: 'Tour', Type: 'Video' };
const doc: LibraryArtifact = { ID: 'ad6f847e-e559-4ff7-b5fd-9317b790c274', Name: 'Notes', Type: 'Markdown Document' };
const version: LibraryVersion = { ID: '4d6c1541-84db-431a-b814-88caa684b1c0', ArtifactID: video.ID.toUpperCase(), VersionNumber: 8 };
const cut: LibraryRendition = {
    ID: '6d6f847e-e559-4ff7-b5fd-9317b790c276', MediaKind: 'Video', OutputArtifactVersionID: version.ID.toUpperCase(), Status: 'Published', Format: 'mp4',
};

type Fixture = ComponentFixture<PageBlockEditorComponent>;

function render() {
    const queries: RunViewParams[] = [];
    const provider = CreateFakeProvider<LibraryArtifact | LibraryVersion | LibraryRendition>({
        runViewResults: params => {
            queries.push(params);
            switch (params.EntityName) {
                case 'MJ: Artifacts': return params.UserSearchString || String(params.ExtraFilter).includes(doc.ID) ? [doc] : [video, doc];
                case 'MJ: Artifact Versions': return [version, { ...version, ID: doc.ID, ArtifactID: doc.ID }];
                case 'MJ: Artifact Renditions': return [cut];
                default: return [];
            }
        },
    });
    const fixture = RenderComponentFixture(PageBlockEditorComponent, { inputs: { Spec: CreateEmptyPageSpec(), Provider: provider } });
    const changes = Capture(fixture.componentInstance.SpecChange);
    Click(fixture, '[data-block-type="artifact-embed"]');
    fixture.detectChanges();
    return { fixture, changes, queries };
}

async function settle(fixture: Fixture): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0)); // Let the provider finish before Angular checks stability.
    await fixture.whenStable();
    fixture.detectChanges();
}

function select(fixture: Fixture, testID: string, value: string): void {
    const element = Query(fixture, '[data-testid="' + testID + '"]') as HTMLSelectElement;
    element.value = value;
    element.dispatchEvent(new Event('change'));
    fixture.detectChanges();
}

describe('ArtifactBlockConfigComponent through PageBlockEditor', () => {
    afterEach(() => vi.useRealTimers());

    it('searches the provider on the server and leaves pinning explicit', async () => {
        const { fixture, queries, changes } = render();
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="artifact-result"]')).toHaveLength(2);
        expect(Text(fixture, '.type')).toBe('Video');
        expect(Query(fixture, '[data-testid="artifact-policy"]')).toBeNull();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        TypeInto(fixture, 'input[type="search"]', 'Notes');
        await vi.advanceTimersByTimeAsync(300);
        fixture.detectChanges();
        expect(queries.at(-1)).toMatchObject({ EntityName: 'MJ: Artifacts', UserSearchString: 'Notes', ResultType: 'simple', Fields: ['ID', 'Name', 'Type'] });
        expect(QueryAll(fixture, '[data-testid="artifact-result"]')).toHaveLength(1);
        Click(fixture, '[data-testid="artifact-result"]');
        fixture.detectChanges();
        expect(changes.at(-1)?.Blocks[0].Props).toMatchObject({ ArtifactID: doc.ID, VersionID: '' });
    });

    it('pins an allowed version, schedules a snapshot, configures playback and duplicates the occurrence', async () => {
        const { fixture, changes, queries } = render();
        await settle(fixture);
        Click(fixture, '[data-testid="artifact-result"]');
        fixture.detectChanges();
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="artifact-version"] option')).toHaveLength(2);
        select(fixture, 'artifact-version', version.ID);
        select(fixture, 'artifact-audience', 'Both');
        await settle(fixture);
        expect(Text(fixture, '.notice')).toContain('Anyone');
        expect(Text(fixture, '.notice')).toContain('up to six minutes');
        expect(Text(fixture, '.preview')).toContain('Tour · v8');
        expect(queries.at(-1)?.EntityName).toBe('MJ: Artifact Renditions');
        expect(Text(fixture, 'fieldset')).toContain('mp4');
        select(fixture, 'artifact-chrome', 'minimal');
        select(fixture, 'artifact-policy', 'Scheduled');
        select(fixture, 'artifact-frequency', 'Custom');
        TypeInto(fixture, '[data-testid="artifact-interval"]', '14');
        fixture.detectChanges();
        expect(fixture.componentInstance.ErrorCount).toBeGreaterThan(0);
        TypeInto(fixture, '[data-testid="artifact-interval"]', '45');
        fixture.detectChanges();
        for (const toggle of QueryAll(fixture, '.playback input')) {
            (toggle as HTMLInputElement).click();
            fixture.detectChanges();
        }
        expect(fixture.componentInstance.ErrorCount).toBe(0);
        const props = changes.at(-1)?.Blocks[0].Props;
        expect(props).toMatchObject({
            ArtifactID: video.ID, VersionID: version.ID, Audience: 'Both', EmbedChrome: 'minimal',
            SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Custom', IntervalMinutes: 45 } },
            MediaPlayback: { AutoplayMuted: true, Loop: true, ShowControls: false },
        });
        Click(fixture, '[data-testid="pbe-block-duplicate"]');
        fixture.detectChanges();
        expect(changes.at(-1)?.Blocks[1]).toEqual({ ID: 'artifact-embed-2', Type: 'artifact-embed', Props: props });
        select(fixture, 'artifact-audience', 'Authenticated');
        expect(changes.at(-1)?.Blocks[1].Props).toEqual({ ArtifactID: video.ID, VersionID: version.ID, Audience: 'Authenticated' });
        expect(Query(fixture, '[data-testid="artifact-policy"]')).toBeNull();
    });

    it('clears the old provider’s results and rejects writes when read-only', async () => {
        const { fixture, changes } = render();
        await settle(fixture);
        fixture.componentRef.setInput('Readonly', true);
        fixture.detectChanges();
        Click(fixture, '[data-testid="artifact-result"]');
        expect(changes).toHaveLength(1);
        fixture.componentRef.setInput('Provider', CreateFakeProvider());
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="artifact-result"]')).toHaveLength(0);
    });
});

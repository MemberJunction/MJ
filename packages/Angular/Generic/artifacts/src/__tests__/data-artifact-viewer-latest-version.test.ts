// The node preset has no Angular linker; the JIT compiler lets partially compiled Angular libraries load.
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import { ArtifactMetadataEngine, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { DataArtifactViewerComponent } from '../lib/components/plugins/data-artifact-viewer.component';

/**
 * The data viewer's "latest version" drives its saved-query toolbar. The artifact-wide version
 * cache can hold versions from other branches of a conversation; when the viewer panel hands the
 * plugin the version numbers visible in its scope, the latest version is the greatest of those.
 */

type SyncSeam = { initQuerySyncState: () => Promise<void> };

const ARTIFACT_ID = 'a1';

function stubEntity<T extends object>(fields: Partial<T>): T {
    return Object.assign(Object.create(null) as T, fields);
}

function cachedVersions(numbers: number[]): MJArtifactVersionEntity[] {
    return [...numbers]
        .sort((a, b) => b - a)
        .map((n) => stubEntity<MJArtifactVersionEntity>({ ID: `ver-${n}`, ArtifactID: ARTIFACT_ID, VersionNumber: n, Content: '{}' }));
}

function viewerAt(versionNumber: number, visible: number[] | null): DataArtifactViewerComponent {
    const cdr = stubEntity<ChangeDetectorRef>({ detectChanges: () => undefined, markForCheck: () => undefined });
    const viewer = new DataArtifactViewerComponent(cdr);
    viewer.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ID: `ver-${versionNumber}`, ArtifactID: ARTIFACT_ID, VersionNumber: versionNumber, Content: '{}' });
    viewer.VisibleVersionNumbers = visible;
    viewer.spec = {};
    return viewer;
}

describe('DataArtifactViewerComponent latest version', () => {
    beforeEach(() => {
        const engine = ArtifactMetadataEngine.Instance;
        const versions = cachedVersions([1, 2, 4, 5]);
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'LoadVersionsForArtifact').mockResolvedValue(versions);
        vi.spyOn(engine, 'GetCachedVersionsForArtifact').mockReturnValue(versions);
    });

    it('is the greatest visible version when the viewer passes visible version numbers', async () => {
        const engine = ArtifactMetadataEngine.Instance;
        const viewer = viewerAt(4, [1, 2, 4]);
        await (Object.assign(viewer) as SyncSeam).initQuerySyncState();
        expect(viewer.LatestVersionNumber).toBe(4);
        expect(viewer.IsLatestVersion).toBe(true);
        expect(viewer.QuerySyncState).toBe('no-query-latest');
        // Skips redundant full-Content LoadVersionsForArtifact when panel already passed VisibleVersionNumbers and there is no savedQueryId
        expect(engine.LoadVersionsForArtifact).not.toHaveBeenCalled();
    });

    it('still loads versions when savedQueryId is set so EffectiveSavedAtVersion resolves across versions', async () => {
        const engine = ArtifactMetadataEngine.Instance;
        const viewer = viewerAt(4, [1, 2, 4]);
        viewer.spec = { savedQueryId: 'q-123', savedAtVersionNumber: 2 };
        await (Object.assign(viewer) as SyncSeam).initQuerySyncState();
        expect(engine.LoadVersionsForArtifact).toHaveBeenCalledWith('a1', undefined, undefined);
    });

    it('overlaps initQuerySyncState and loadTableData(0) in ngOnInit instead of serializing SQL behind metadata sync', async () => {
        const viewer = viewerAt(1, [1]);
        let resolveSync!: () => void;
        const syncGate = new Promise<void>(resolve => { resolveSync = resolve; });
        const events: string[] = [];

        const internals = Object.assign(viewer) as {
            parseJsonContent: () => Record<string, unknown>;
            initQuerySyncState: () => Promise<void>;
            resolveExcelAddinAvailability: () => Promise<void>;
            loadTableData: (idx: number) => Promise<void>;
        };
        internals.parseJsonContent = () => ({
            title: 'Live Query',
            columns: [{ field: 'ID' }],
            metadata: { sql: 'SELECT 1 AS ID' },
        });
        internals.initQuerySyncState = vi.fn(async () => {
            events.push('sync:start');
            await syncGate;
            events.push('sync:end');
        });
        internals.resolveExcelAddinAvailability = vi.fn(async () => undefined);
        internals.loadTableData = vi.fn(async () => {
            events.push('table:run');
        });

        const initPromise = viewer.ngOnInit();
        await Promise.resolve();
        // loadTableData must start BEFORE initQuerySyncState finishes waiting on metadata sync
        expect(events).toEqual(['sync:start', 'table:run']);
        resolveSync();
        await initPromise;
        expect(events).toEqual(['sync:start', 'table:run', 'sync:end']);
    });

    it('is the artifact-wide latest version without visible version numbers', async () => {
        const viewer = viewerAt(4, null);
        await (Object.assign(viewer) as SyncSeam).initQuerySyncState();
        expect(viewer.LatestVersionNumber).toBe(5);
        expect(viewer.IsLatestVersion).toBe(false);
        expect(viewer.QuerySyncState).toBe('no-query-older');
    });

    it('is the artifact-wide latest version when the visible list is empty', async () => {
        const viewer = viewerAt(4, []);
        await (Object.assign(viewer) as SyncSeam).initQuerySyncState();
        expect(viewer.LatestVersionNumber).toBe(5);
    });
});

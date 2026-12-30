import { describe, expect, expectTypeOf, it } from 'vitest';
import type { EmbedContractSpec } from '../types/view-config-schemas.js';

describe('universal embed contract', () => {
    const legacy: EmbedContractSpec = {
        SourceKind: 'artifact', TargetId: 'a', VersionId: 'v', DisplayMode: 'snapshot', RefreshPolicy: 'pinned'
    };

    it('leaves legacy execution, refresh and version spelling intact', () => {
        expect(JSON.parse(JSON.stringify(legacy))).toEqual(legacy);
        expectTypeOf<EmbedContractSpec['EmbedChrome']>().toEqualTypeOf<'content-only' | 'minimal' | 'full' | undefined>();
        expectTypeOf<{ Mode: 'Live' }>().not.toMatchTypeOf<NonNullable<EmbedContractSpec['SnapshotPolicy']>>();
    });

    it('serializes playback independently of viewer refresh', () => {
        const embed: EmbedContractSpec = {
            ...legacy, EmbedChrome: 'minimal', MediaPlayback: { AutoplayMuted: true, Loop: false, ShowControls: false },
            RenditionID: 'published', SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Custom', IntervalMinutes: 15 } }
        };
        expect(JSON.parse(JSON.stringify(embed))).toEqual(embed);
        expect(embed.RefreshPolicy).toBe('pinned');
    });
});

import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import { RunNotetakerAudioRetentionSweep } from '../notetaker';
import { ClaimNotetakerSessionLease, ReadNotetakerLease, WriteNotetakerLease } from '../notetaker/notetaker-lease';

const NOW = new Date('2026-12-05T10:00:00Z');
const USER = { ID: 'u', Name: 'System' } as UserInfo;
const purgeLease = (heartbeatAt: string) =>
    WriteNotetakerLease(null, { token: 'other', phase: 'Purging', claimedAt: heartbeatAt, heartbeatAt });

function makeSession(status: string, config: string | null = null) {
    const saves: Array<{ Status: string; Phase: string | null }> = [];
    const session = {
        ID: '44444444-4444-4444-8444-444444444444', Status: status, TranscriptID: '55555555-5555-4555-8555-555555555555',
        ErrorMessage: 'Speech-to-text failed', ConfigurationJSON: config, ShardsPurgedAt: null as Date | null, LatestResult: null,
        Save: vi.fn(async () => {
            saves.push({ Status: session.Status, Phase: ReadNotetakerLease(session.ConfigurationJSON)?.phase ?? null });
            return true;
        }),
    };
    return { session, saves };
}

function makeProvider(session: object, recentShardQuery: object = { Success: true, Results: [] }) {
    const deleteShard = vi.fn(async () => true);
    const provider = {
        GetEntityObject: vi.fn(),
        RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
            if (p.EntityName === 'MJ: Notetaker Recording Shards') {
                return p.Fields ? recentShardQuery : { Success: true, Results: [{ ID: 'shard', Delete: deleteShard }] };
            }
            return { Success: true, Results: p.ExtraFilter?.includes('ShardsPurgedAt IS NULL') ? [session] : [] };
        }),
    } as Partial<IMetadataProvider> as IMetadataProvider;
    return { provider, deleteShard };
}

describe('Notetaker audio retention sweep', () => {
    it('purges the shards of an expired Failed session under a lease and keeps its status and error', async () => {
        const { session, saves } = makeSession('Failed', JSON.stringify({ language: 'en' }));
        const { provider, deleteShard } = makeProvider(session);
        const result = await RunNotetakerAudioRetentionSweep(USER, { Provider: provider, Now: NOW });
        expect(result.TotalShardsDeleted).toBe(1);
        expect(deleteShard).toHaveBeenCalledTimes(1);
        expect(saves).toEqual([{ Status: 'Failed', Phase: 'Purging' }, { Status: 'Failed', Phase: null }]);
        expect(session.ErrorMessage).toBe('Speech-to-text failed');
        expect(session.ConfigurationJSON).toBe(JSON.stringify({ language: 'en' }));
        expect(session.ShardsPurgedAt).toEqual(NOW);
    });

    it('skips a Failed session that another sweep is purging, and takes over a stale purge lease', async () => {
        const fresh = makeSession('Failed', purgeLease('2026-12-05T09:59:00Z'));
        const freshProvider = makeProvider(fresh.session);
        await RunNotetakerAudioRetentionSweep(USER, { Provider: freshProvider.provider, Now: NOW });
        expect(freshProvider.deleteShard).not.toHaveBeenCalled();
        expect(fresh.saves).toEqual([]);

        const stale = makeSession('Failed', purgeLease('2026-12-05T09:00:00Z'));
        const staleProvider = makeProvider(stale.session);
        await RunNotetakerAudioRetentionSweep(USER, { Provider: staleProvider.provider, Now: NOW });
        expect(staleProvider.deleteShard).toHaveBeenCalledTimes(1);
    });

    it('refuses a transcription claim while the shards are being purged', async () => {
        const claim = (heartbeatAt: string) => {
            const { session } = makeSession('Failed', purgeLease(heartbeatAt));
            return ClaimNotetakerSessionLease({
                Session: session as Partial<MJNotetakerSessionEntity> as MJNotetakerSessionEntity,
                ObservedStatus: 'Failed', TargetStatus: 'Transcribing', Now: NOW,
            });
        };
        await expect(claim('2026-12-05T09:59:00Z')).rejects.toThrow(/being purged/);
        await expect(claim('2026-12-05T09:00:00Z')).resolves.toMatchObject({ ClaimToken: expect.any(String) });
    });

    it('records a failure and deletes nothing when the query for recent shards fails', async () => {
        const { session } = makeSession('Recording');
        const { provider, deleteShard } = makeProvider(session, { Success: false, ErrorMessage: 'timeout', Results: [] });
        const result = await RunNotetakerAudioRetentionSweep(USER, { Provider: provider, Now: NOW });
        expect(result.Failures).toEqual([expect.stringContaining('timeout')]);
        expect(deleteShard).not.toHaveBeenCalled();
        expect(session.Save).not.toHaveBeenCalled();
        expect(session.Status).toBe('Recording');
    });
});

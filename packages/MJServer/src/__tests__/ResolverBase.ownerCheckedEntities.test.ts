import 'reflect-metadata';
/**
 * `ResolverBase.UpdateRecord` starts an update of `MJ: Resource Permissions` and `MJ: User Routines`
 * from the stored row, even when the entity does not track record changes and the client sends
 * complete `OldValues___`. The entity object is a stub that reports which baseline the resolver used.
 */
import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { DatabaseProviderBase } from '@memberjunction/core';
import type { PubSubEngine } from 'type-graphql';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

const USER = new UserInfo(null, { ID: 'u-1', Name: 'Probe', Email: 'probe@example.test', IsActive: true, UserRoles: [] });
const PAYLOAD: UserPayload = { email: USER.Email, userRecord: USER, sessionId: 'test-session' };
const PUB_SUB = { publish: async (): Promise<void> => undefined } as unknown as PubSubEngine;
const STORED_ROW = 'baseline: stored row';
const CLIENT_OLD_VALUES = 'baseline: client OldValues';

/** A provider whose entity object stops the update as soon as the baseline is chosen. */
function stubProvider(entityName: string): DatabaseProviderBase {
    const entityObject = {
        EntityInfo: { Name: entityName, TrackRecordChanges: false, PrimaryKeys: [{ Name: 'ID', CodeName: 'ID' }] },
        InnerLoad: async (): Promise<boolean> => true,
        LoadFromData: async (): Promise<boolean> => {
            throw new Error(CLIENT_OLD_VALUES);
        },
    };
    return { GetEntityObject: async () => entityObject } as unknown as DatabaseProviderBase;
}

class Probe extends ResolverBase {
    protected override async TestAndSetClientOldValuesToDBValues(): Promise<void> {
        throw new Error(STORED_ROW);
    }

    /** Runs an update with complete client OldValues and returns the baseline the resolver chose. */
    public async Baseline(entityName: string): Promise<string> {
        const input = { ID: 'row-1', Status: 'Revoked', OldValues___: [{ Key: 'ID', Value: 'row-1' }, { Key: 'Status', Value: 'Approved' }] };
        try {
            await this.UpdateRecord(entityName, input, stubProvider(entityName), PAYLOAD, PUB_SUB);
            return 'no baseline';
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }
}

describe('ResolverBase.UpdateRecord for entities with owner checks on stored values', () => {
    it('always loads a resource permission, so its grant rule compares against the stored row', async () => {
        expect(await new Probe().Baseline('MJ: Resource Permissions')).toBe(STORED_ROW);
    });

    it('always loads a user routine, so its owner rule compares against the stored row', async () => {
        expect(await new Probe().Baseline('MJ: User Routines')).toBe(STORED_ROW);
    });

    it('always loads a conversation message, so its authorship rule compares against the stored row', async () => {
        expect(await new Probe().Baseline('MJ: Conversation Details')).toBe(STORED_ROW);
    });

    it('uses client OldValues for an untracked entity without such a rule', async () => {
        expect(await new Probe().Baseline('MJ: Probe Entity')).toBe(CLIENT_OLD_VALUES);
    });
});

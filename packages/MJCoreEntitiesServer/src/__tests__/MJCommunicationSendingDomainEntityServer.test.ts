import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerOperationScopeManager } from '@memberjunction/core';
import { MJCommunicationSendingDomainEntity } from '@memberjunction/core-entities';
import { RunWithTrustedSendingDomainTransition } from '@memberjunction/communication-engine';
import {
    ClearDnsRecordValidation,
    MJCommunicationSendingDomainEntityServer,
} from '../custom/MJCommunicationSendingDomainEntityServer.server';

type DomainStatus = MJCommunicationSendingDomainEntity['Status'];

const VALIDATED_RECORDS = JSON.stringify([
    { Type: 'TXT', Purpose: 'SPF', Host: 'example.com', Value: 'v=spf1 ~all', Validated: true },
    { Type: 'TXT', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 'k=rsa', Validated: true },
]);

describe('ClearDnsRecordValidation', () => {
    it('marks every stored record as not validated and keeps the rest of each record', () => {
        const cleared = JSON.parse(ClearDnsRecordValidation(VALIDATED_RECORDS) ?? '[]') as Array<{ Host: string; Validated: boolean }>;
        expect(cleared.map((r) => r.Validated)).toEqual([false, false]);
        expect(cleared[1].Host).toBe('s1._domainkey.example.com');
    });

    it('leaves null, blank and unparseable values as they are', () => {
        expect(ClearDnsRecordValidation(null)).toBeNull();
        expect(ClearDnsRecordValidation('')).toBe('');
        expect(ClearDnsRecordValidation('not json')).toBe('not json');
        expect(ClearDnsRecordValidation('{"a":1}')).toBe('{"a":1}');
    });
});

describe('MJCommunicationSendingDomainEntityServer.Save', () => {
    afterEach(() => vi.restoreAllMocks());

    interface DomainSetup {
        Status: DomainStatus;
        /** The status the row has in the database. Defaults to `Status` (the status is not being changed). */
        PriorStatus?: DomainStatus;
        IsSaved?: boolean;
        DirtyFields?: string[];
        ProviderDomainID?: string | null;
    }

    function makeDomain(fields: DomainSetup) {
        const entity = Object.create(MJCommunicationSendingDomainEntityServer.prototype) as MJCommunicationSendingDomainEntityServer;
        const priorStatus = fields.PriorStatus ?? fields.Status;
        const dirty = new Set(fields.DirtyFields ?? []);
        if (priorStatus !== fields.Status) {
            dirty.add('Status');
        }
        const denied: string[] = [];
        Object.defineProperties(entity, {
            Domain: { value: 'mail.example.com', writable: true, configurable: true },
            Status: { value: fields.Status, writable: true, configurable: true },
            VerifiedAt: { value: new Date('2026-01-01T00:00:00Z'), writable: true, configurable: true },
            DNSRecords: { value: VALIDATED_RECORDS, writable: true, configurable: true },
            ProviderDomainID: { value: fields.ProviderDomainID ?? '12345', writable: true, configurable: true },
            IsSaved: { value: fields.IsSaved ?? true, configurable: true },
            Dirty: { get: () => dirty.size > 0, configurable: true },
            GetFieldByName: {
                value: (name: string) => ({ Dirty: dirty.has(name), OldValue: name === 'Status' ? priorStatus : undefined }),
                configurable: true,
            },
            RegisterResultHistoryEntry: { value: (entry: { Message: string }) => denied.push(entry.Message), configurable: true },
        });
        const baseSave = vi.spyOn(MJCommunicationSendingDomainEntity.prototype, 'Save').mockResolvedValue(true);
        return { entity, baseSave, denied };
    }

    function expectReset(entity: MJCommunicationSendingDomainEntityServer): void {
        expect(entity.Status).toBe('Pending');
        expect(entity.VerifiedAt).toBeNull();
        const records = JSON.parse(entity.DNSRecords ?? '[]') as Array<{ Validated: boolean }>;
        expect(records.every((r) => r.Validated === false)).toBe(true);
    }

    describe('a change that makes the earlier verification stale', () => {
        it.each(['Domain', 'CommunicationProviderID', 'CredentialID', 'ProviderDomainID', 'DNSRecords'])(
            'puts a Verified domain back to Pending when %s changes',
            async (field) => {
                const { entity, baseSave } = makeDomain({ Status: 'Verified', DirtyFields: [field] });

                expect(await entity.Save()).toBe(true);

                expectReset(entity);
                expect(baseSave).toHaveBeenCalledTimes(1);
            },
        );

        it.each(['Domain', 'CommunicationProviderID', 'CredentialID'])(
            'clears the provider domain ID when %s changes, since it names the old registration',
            async (field) => {
                const { entity } = makeDomain({ Status: 'Verified', DirtyFields: [field] });

                await entity.Save();

                expect(entity.ProviderDomainID).toBeNull();
            },
        );

        it('keeps a provider domain ID the same save supplies', async () => {
            const { entity } = makeDomain({ Status: 'Pending', DirtyFields: ['Domain', 'ProviderDomainID'], ProviderDomainID: '777' });

            await entity.Save();

            expect(entity.ProviderDomainID).toBe('777');
        });

        it('keeps Verified when only a verification timestamp changes', async () => {
            const { entity } = makeDomain({ Status: 'Verified', DirtyFields: ['LastVerifiedAt'] });

            await entity.Save();

            expect(entity.Status).toBe('Verified');
            expect(entity.DNSRecords).toBe(VALIDATED_RECORDS);
        });
    });

    describe('Verified is set only by a verification', () => {
        it('refuses a new row created as Verified', async () => {
            const { entity, baseSave, denied } = makeDomain({ Status: 'Verified', IsSaved: false, DirtyFields: ['Domain', 'Status'] });

            expect(await entity.Save()).toBe(false);

            expect(baseSave).not.toHaveBeenCalled();
            expect(denied[0]).toContain('Verify DNS');
        });

        it.each<DomainStatus>(['Pending', 'Failed'])('refuses changing a %s row to Verified', async (prior) => {
            const { entity, baseSave } = makeDomain({ Status: 'Verified', PriorStatus: prior });

            expect(await entity.Save()).toBe(false);

            expect(baseSave).not.toHaveBeenCalled();
        });

        it('saves a new Pending row untouched', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Pending', IsSaved: false, DirtyFields: ['Domain', 'Status'] });

            expect(await entity.Save()).toBe(true);

            expect(entity.Status).toBe('Pending');
            expect(baseSave).toHaveBeenCalledTimes(1);
        });

        it('lets the verify operation set Verified and write the checked DNS records', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Verified', PriorStatus: 'Pending', DirtyFields: ['DNSRecords'] });

            const saved = await RunWithTrustedSendingDomainTransition(entity, 'Verify', () => entity.Save());

            expect(saved).toBe(true);
            expect(entity.Status).toBe('Verified');
            expect(entity.DNSRecords).toBe(VALIDATED_RECORDS);
            expect(baseSave).toHaveBeenCalledTimes(1);
        });

        it('does not extend the verify scope to another domain row', async () => {
            const other = makeDomain({ Status: 'Pending' }).entity;
            const { entity, baseSave } = makeDomain({ Status: 'Verified', PriorStatus: 'Pending' });

            const saved = await RunWithTrustedSendingDomainTransition(other, 'Verify', () => entity.Save());

            expect(saved).toBe(false);
            expect(baseSave).not.toHaveBeenCalled();
        });

        it('refuses it inside a client mutation, even in the verify scope', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Verified', PriorStatus: 'Pending' });

            const saved = await RunWithTrustedSendingDomainTransition(entity, 'Verify', () =>
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => entity.Save()),
            );

            expect(saved).toBe(false);
            expect(baseSave).not.toHaveBeenCalled();
        });
    });

    describe('Revoked is terminal outside a reinstate', () => {
        it.each<DomainStatus>(['Pending', 'Verified', 'Failed'])('refuses changing a Revoked row to %s', async (next) => {
            const { entity, baseSave, denied } = makeDomain({ Status: next, PriorStatus: 'Revoked' });

            expect(await entity.Save()).toBe(false);

            expect(baseSave).not.toHaveBeenCalled();
            expect(denied[0]).toContain('Reinstate');
        });

        it('refuses bringing a Revoked row back by editing its domain and status together', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Pending', PriorStatus: 'Revoked', DirtyFields: ['Domain'] });

            expect(await entity.Save()).toBe(false);

            expect(baseSave).not.toHaveBeenCalled();
        });

        it.each(['Domain', 'DNSRecords', 'CredentialID'])('refuses an edit of %s on a Revoked row', async (field) => {
            const { entity, baseSave } = makeDomain({ Status: 'Revoked', DirtyFields: [field] });

            expect(await entity.Save()).toBe(false);

            expect(baseSave).not.toHaveBeenCalled();
        });

        it('lets a save that changes nothing on a Revoked row through', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Revoked' });

            expect(await entity.Save()).toBe(true);

            expect(entity.Status).toBe('Revoked');
            expect(baseSave).toHaveBeenCalledTimes(1);
        });

        it('lets any other row be revoked', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Revoked', PriorStatus: 'Verified' });

            expect(await entity.Save()).toBe(true);

            expect(entity.Status).toBe('Revoked');
            expect(baseSave).toHaveBeenCalledTimes(1);
        });

        it('lets the reinstate operation move a Revoked row to Pending', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Pending', PriorStatus: 'Revoked', DirtyFields: ['ProviderDomainID', 'DNSRecords'] });

            const saved = await RunWithTrustedSendingDomainTransition(entity, 'Reinstate', () => entity.Save());

            expect(saved).toBe(true);
            expect(entity.Status).toBe('Pending');
            expect(baseSave).toHaveBeenCalledTimes(1);
        });

        it.each<DomainStatus>(['Verified', 'Failed'])('refuses a reinstate straight to %s', async (next) => {
            const { entity, baseSave } = makeDomain({ Status: next, PriorStatus: 'Revoked' });

            const saved = await RunWithTrustedSendingDomainTransition(entity, 'Reinstate', () => entity.Save());

            expect(saved).toBe(false);
            expect(baseSave).not.toHaveBeenCalled();
        });

        it('does not let the verify scope bring a Revoked row back', async () => {
            const { entity, baseSave } = makeDomain({ Status: 'Verified', PriorStatus: 'Revoked' });

            const saved = await RunWithTrustedSendingDomainTransition(entity, 'Verify', () => entity.Save());

            expect(saved).toBe(false);
            expect(baseSave).not.toHaveBeenCalled();
        });
    });
});

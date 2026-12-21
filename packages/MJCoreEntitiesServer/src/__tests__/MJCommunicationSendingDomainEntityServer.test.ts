import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJCommunicationSendingDomainEntity } from '@memberjunction/core-entities';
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

    function makeDomain(fields: { Status: DomainStatus; IsSaved?: boolean; DirtyFields?: string[] }) {
        const entity = Object.create(MJCommunicationSendingDomainEntityServer.prototype) as MJCommunicationSendingDomainEntityServer;
        const dirty = new Set(fields.DirtyFields ?? []);
        Object.defineProperties(entity, {
            Status: { value: fields.Status, writable: true, configurable: true },
            VerifiedAt: { value: new Date('2026-01-01T00:00:00Z'), writable: true, configurable: true },
            DNSRecords: { value: VALIDATED_RECORDS, writable: true, configurable: true },
            IsSaved: { value: fields.IsSaved ?? true, configurable: true },
            GetFieldByName: { value: (name: string) => ({ Dirty: dirty.has(name) }), configurable: true },
        });
        const baseSave = vi.spyOn(MJCommunicationSendingDomainEntity.prototype, 'Save').mockResolvedValue(true);
        return { entity, baseSave };
    }

    it.each(['Domain', 'CommunicationProviderID', 'CredentialID', 'ProviderDomainID'])(
        'puts a Verified domain back to Pending when %s changes',
        async (field) => {
            const { entity, baseSave } = makeDomain({ Status: 'Verified', DirtyFields: [field] });

            expect(await entity.Save()).toBe(true);

            expect(entity.Status).toBe('Pending');
            expect(entity.VerifiedAt).toBeNull();
            const records = JSON.parse(entity.DNSRecords ?? '[]') as Array<{ Validated: boolean }>;
            expect(records.every((r) => r.Validated === false)).toBe(true);
            expect(baseSave).toHaveBeenCalledTimes(1);
        },
    );

    it('keeps Verified when only DNS records or verification timestamps change', async () => {
        const { entity } = makeDomain({ Status: 'Verified', DirtyFields: ['DNSRecords', 'LastVerifiedAt'] });

        await entity.Save();

        expect(entity.Status).toBe('Verified');
        expect(entity.VerifiedAt).toBeInstanceOf(Date);
        expect(entity.DNSRecords).toBe(VALIDATED_RECORDS);
    });

    it('keeps a Revoked domain Revoked when its identity is edited', async () => {
        const { entity } = makeDomain({ Status: 'Revoked', DirtyFields: ['Domain'] });

        await entity.Save();

        expect(entity.Status).toBe('Revoked');
    });

    it('does not touch a new row', async () => {
        const { entity } = makeDomain({ Status: 'Verified', IsSaved: false, DirtyFields: ['Domain'] });

        await entity.Save();

        expect(entity.Status).toBe('Verified');
    });
});

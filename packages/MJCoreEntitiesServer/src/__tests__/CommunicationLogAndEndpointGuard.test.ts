import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    RunWithTrustedInboundCommsIngress,
} from '@memberjunction/communication-engine';
import type { MJCommunicationEndpointEntity, MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { COMMUNICATION_BASE_MESSAGE_TYPE_IDS } from '@memberjunction/ai-core-plus';
import {
    INBOUND_LOG_FORGERY_REFUSED,
    MJCommunicationLogEntityServer,
} from '../custom/MJCommunicationLogEntityServer.server';
import {
    ENDPOINT_CHANNEL_IMMUTABLE,
    ENDPOINT_VALUE_CHANGE_REFUSED,
    ENDPOINT_VALUE_HASH_IMMUTABLE,
    ENDPOINT_VALUE_HASH_MISMATCH,
    MJCommunicationEndpointEntityServer,
} from '../custom/MJCommunicationEndpointEntityServer.server';

const REGULAR_USER_ID = '11111111-1111-4111-8111-111111111111';
const SYSTEM_USER_ID = '22222222-2222-4222-8222-222222222222';
const ENDPOINT_ID = '33333333-3333-4333-8333-333333333333';
const BASE_TYPE_SMS = 'FBA5CCEC-6A37-EF11-86D4-000D3A4E707E';

function makeUser(id: string, type: 'User' | 'Owner' = 'User'): UserInfo {
    return {
        ID: id,
        Name: type === 'Owner' ? 'System' : 'Alice',
        Email: type === 'Owner' ? 'system@example.com' : 'alice@example.com',
        Type: type,
        UserRoles: [],
    } as unknown as UserInfo;
}

function sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

describe('MJCommunicationLogEntityServer guards Receiving rows', () => {
    it('refuses non-System and non-ingress Receiving log writes and deletes with INBOUND_LOG_FORGERY_REFUSED while allowing trusted ingress and Sending operations', async () => {
        const regularUser = makeUser(REGULAR_USER_ID, 'User');
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const isSysSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => u?.ID === SYSTEM_USER_ID);
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJCommunicationLogEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);
        const superDeleteSpy = vi
            .spyOn(Object.getPrototypeOf(MJCommunicationLogEntityServer.prototype) as BaseEntity, 'Delete')
            .mockResolvedValue(true);

        const buildLog = (opts: {
            user: UserInfo;
            direction: MJCommunicationLogEntity['Direction'];
            isSaved?: boolean;
            priorDirection?: MJCommunicationLogEntity['Direction'];
            complianceDecision?: string | null;
        }) => {
            const results: Array<{ Message: string }> = [];
            const provider = { ProviderType: 'Database', CurrentUser: opts.user } as Partial<IMetadataProvider> as IMetadataProvider;
            const inst = Object.create(MJCommunicationLogEntityServer.prototype) as MJCommunicationLogEntityServer;
            Object.defineProperties(inst, {
                IsSaved: { get: () => opts.isSaved ?? false },
                Direction: { get: () => opts.direction },
                ComplianceDecision: { get: () => opts.complianceDecision ?? null },
                ProviderToUse: { get: () => provider },
                ContextCurrentUser: { get: () => opts.user },
                GetFieldByName: {
                    value: (name: string) =>
                        name === 'Direction' && opts.priorDirection
                            ? { Name: 'Direction', OldValue: opts.priorDirection, Dirty: opts.priorDirection !== opts.direction }
                            : null,
                },
                RegisterResultHistoryEntry: { value: (e: { Message: string }) => results.push(e) },
            });
            return { entity: inst, results };
        };

        try {
            // 1. Non-System user creating a forged Direction='Receiving' row -> REFUSED
            const forgedCreate = buildLog({ user: regularUser, direction: 'Receiving' });
            expect(await forgedCreate.entity.Save()).toBe(false);
            expect(forgedCreate.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 2. System user OUTSIDE trusted ingress scope creating Direction='Receiving' -> REFUSED
            const untrustedSystem = buildLog({ user: systemUser, direction: 'Receiving' });
            expect(await untrustedSystem.entity.Save()).toBe(false);
            expect(untrustedSystem.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 3. Non-System user flipping existing Sending row to Receiving -> REFUSED
            const flippedDirection = buildLog({
                user: regularUser,
                direction: 'Receiving',
                isSaved: true,
                priorDirection: 'Sending',
            });
            expect(await flippedDirection.entity.Save()).toBe(false);
            expect(flippedDirection.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 4. Non-System user smuggling VerifiedAtIngress inside ComplianceDecision on a Sending row -> REFUSED
            const smuggledAttestation = buildLog({
                user: regularUser,
                direction: 'Sending',
                complianceDecision: JSON.stringify({ VerifiedAtIngress: true, IngressPipeline: 'InboundCommsProcessor' }),
            });
            expect(await smuggledAttestation.entity.Save()).toBe(false);
            expect(smuggledAttestation.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 5. Client CRUD boundary masks trusted ingress scope -> REFUSED
            const clientMasked = buildLog({ user: systemUser, direction: 'Receiving' });
            const maskedOk = await RunWithTrustedInboundCommsIngress(clientMasked.entity, () =>
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => clientMasked.entity.Save())
            );
            expect(maskedOk).toBe(false);
            expect(clientMasked.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 6. Positive control: System user inside RunWithTrustedInboundCommsIngress for exact entity -> SUCCEEDS
            const legitIngress = buildLog({ user: systemUser, direction: 'Receiving' });
            const ingressOk = await RunWithTrustedInboundCommsIngress(legitIngress.entity, () =>
                legitIngress.entity.Save()
            );
            expect(ingressOk).toBe(true);

            // 7. Positive control: Regular user creating legitimate Direction='Sending' row -> SUCCEEDS
            const legitSending = buildLog({ user: regularUser, direction: 'Sending' });
            expect(await legitSending.entity.Save()).toBe(true);

            // 8. Non-System user deleting a Receiving row -> REFUSED
            const forgedDelete = buildLog({ user: regularUser, direction: 'Receiving', isSaved: true });
            expect(await forgedDelete.entity.Delete()).toBe(false);
            expect(forgedDelete.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 9. Client CRUD boundary deleting a Receiving row even as System -> REFUSED
            const clientDelete = buildLog({ user: systemUser, direction: 'Receiving', isSaved: true });
            const clientDeleteOk = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                clientDelete.entity.Delete()
            );
            expect(clientDeleteOk).toBe(false);
            expect(clientDelete.results[0]?.Message).toContain(INBOUND_LOG_FORGERY_REFUSED);

            // 10. Positive controls: System non-client delete and regular Sending delete -> SUCCEED
            const systemDelete = buildLog({ user: systemUser, direction: 'Receiving', isSaved: true });
            expect(await systemDelete.entity.Delete()).toBe(true);
            const sendingDelete = buildLog({ user: regularUser, direction: 'Sending', isSaved: true });
            expect(await sendingDelete.entity.Delete()).toBe(true);
        } finally {
            isSysSpy.mockRestore();
            superSaveSpy.mockRestore();
            superDeleteSpy.mockRestore();
        }
    });
});

describe('MJCommunicationEndpointEntityServer guards ValueHash and verification integrity', () => {
    it('computes ValueHash server-side, blocks direct ValueHash/address tampering, and revokes linked verifications on System address update', async () => {
        const regularUser = makeUser(REGULAR_USER_ID, 'User');
        const systemUser = makeUser(SYSTEM_USER_ID, 'Owner');
        const isSysSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => u?.ID === SYSTEM_USER_ID);
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJCommunicationEndpointEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        const linkedPrincipal = {
            ID: 'principal-verified-1',
            IsVerified: true,
            VerifiedAt: new Date('2026-12-01T00:00:00Z') as Date | null,
            VerificationMethod: 'SMS Code' as string | null,
            VerificationCodeHash: null as string | null,
            VerificationCodeExpiresAt: null as Date | null,
            Save: vi.fn(async () => true),
        };

        const buildEndpoint = (opts: {
            user: UserInfo;
            isSaved: boolean;
            baseMessageTypeId?: string;
            normalizedValue: string | null;
            valueHash?: string;
            status?: MJCommunicationEndpointEntity['Status'];
            dirtyFields?: Set<string>;
            runViewImpl?: () => Promise<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }>;
        }) => {
            const state = {
                ID: ENDPOINT_ID,
                BaseMessageTypeID: opts.baseMessageTypeId ?? BASE_TYPE_SMS,
                NormalizedValue: opts.normalizedValue,
                ValueHash: opts.valueHash ?? '',
                Status: opts.status ?? 'Active',
                DirtyFields: opts.dirtyFields ?? new Set<string>(),
            };
            const results: Array<{ Message: string }> = [];
            const provider = {
                ProviderType: 'Database',
                CurrentUser: opts.user,
                RunView: vi.fn(
                    opts.runViewImpl ??
                        (async () => ({
                            Success: true,
                            Results: [linkedPrincipal],
                        }))
                ),
            } as Partial<IMetadataProvider> as IMetadataProvider;

            const inst = Object.create(
                MJCommunicationEndpointEntityServer.prototype
            ) as MJCommunicationEndpointEntityServer;
            Object.defineProperties(inst, {
                ID: { get: () => state.ID },
                IsSaved: { get: () => opts.isSaved },
                BaseMessageTypeID: { get: () => state.BaseMessageTypeID },
                NormalizedValue: {
                    get: () => state.NormalizedValue,
                    set: (v: string | null) => {
                        state.NormalizedValue = v;
                        state.DirtyFields.add('NormalizedValue');
                    },
                },
                ValueHash: {
                    get: () => state.ValueHash,
                    set: (v: string) => {
                        state.ValueHash = v;
                        state.DirtyFields.add('ValueHash');
                    },
                },
                Status: { get: () => state.Status },
                ProviderToUse: { get: () => provider },
                ContextCurrentUser: { get: () => opts.user },
                GetFieldByName: {
                    value: (name: string) =>
                        state.DirtyFields.has(name) ? { Name: name, Dirty: true } : null,
                },
                RegisterResultHistoryEntry: { value: (e: { Message: string }) => results.push(e) },
            });
            return { entity: inst, state, results };
        };

        try {
            // 1. Create without ValueHash -> server computes ValueHash automatically (positive control)
            const autoHash = buildEndpoint({
                user: regularUser,
                isSaved: false,
                normalizedValue: '+15551234567',
            });
            expect(await autoHash.entity.Save()).toBe(true);
            expect(autoHash.state.ValueHash).toBe(sha256('+15551234567'));

            // 2. Create with forged mismatched ValueHash -> REFUSED
            const forgedCreate = buildEndpoint({
                user: regularUser,
                isSaved: false,
                normalizedValue: '+15551234567',
                valueHash: sha256('+15559990000'),
            });
            expect(await forgedCreate.entity.Save()).toBe(false);
            expect(forgedCreate.results[0]?.Message).toContain(ENDPOINT_VALUE_HASH_MISMATCH);

            // 3. Direct update to ValueHash on existing endpoint -> REFUSED
            const hashEdit = buildEndpoint({
                user: regularUser,
                isSaved: true,
                normalizedValue: '+15551234567',
                valueHash: sha256('+15559990000'),
                dirtyFields: new Set(['ValueHash']),
            });
            expect(await hashEdit.entity.Save()).toBe(false);
            expect(hashEdit.results[0]?.Message).toContain(ENDPOINT_VALUE_HASH_IMMUTABLE);

            // 4. Direct update to BaseMessageTypeID -> REFUSED
            const channelEdit = buildEndpoint({
                user: regularUser,
                isSaved: true,
                normalizedValue: '+15551234567',
                dirtyFields: new Set(['BaseMessageTypeID']),
            });
            expect(await channelEdit.entity.Save()).toBe(false);
            expect(channelEdit.results[0]?.Message).toContain(ENDPOINT_CHANNEL_IMMUTABLE);

            // 5. Non-system user changing NormalizedValue on existing endpoint -> REFUSED fail-closed
            const clientAddrChange = buildEndpoint({
                user: regularUser,
                isSaved: true,
                normalizedValue: '+15559990000',
                dirtyFields: new Set(['NormalizedValue']),
            });
            expect(await clientAddrChange.entity.Save()).toBe(false);
            expect(clientAddrChange.results[0]?.Message).toContain(ENDPOINT_VALUE_CHANGE_REFUSED);

            // 6. System user changing NormalizedValue -> recomputes ValueHash AND clears verification on linked principals
            const systemAddrChange = buildEndpoint({
                user: systemUser,
                isSaved: true,
                normalizedValue: '+15558887777',
                valueHash: sha256('+15551234567'),
                dirtyFields: new Set(['NormalizedValue']),
            });
            expect(await systemAddrChange.entity.Save()).toBe(true);
            expect(systemAddrChange.state.ValueHash).toBe(sha256('+15558887777'));
            expect(linkedPrincipal.IsVerified).toBe(false);
            expect(linkedPrincipal.VerifiedAt).toBeNull();
            expect(linkedPrincipal.VerificationMethod).toBeNull();
            expect(linkedPrincipal.Save).toHaveBeenCalledTimes(1);

            // 7. Positive control: updating non-identity health fields succeeds without touching principals
            const healthUpdate = buildEndpoint({
                user: regularUser,
                isSaved: true,
                normalizedValue: '+15551234567',
                valueHash: sha256('+15551234567'),
                status: 'Soft Bouncing',
                dirtyFields: new Set(['Status', 'SoftBounceCount']),
            });
            expect(await healthUpdate.entity.Save()).toBe(true);

            // 8. Channel-aware canonicalization: Email lowercasing + SMS E.164 normalization before ValueHash
            const emailEndpoint = buildEndpoint({
                user: regularUser,
                isSaved: false,
                baseMessageTypeId: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL,
                normalizedValue: 'Alice <Alice@Example.COM>',
            });
            expect(await emailEndpoint.entity.Save()).toBe(true);
            expect(emailEndpoint.state.NormalizedValue).toBe('alice@example.com');
            expect(emailEndpoint.state.ValueHash).toBe(sha256('alice@example.com'));

            const smsEndpoint = buildEndpoint({
                user: regularUser,
                isSaved: false,
                baseMessageTypeId: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS,
                normalizedValue: '(555) 234-5678',
            });
            expect(await smsEndpoint.entity.Save()).toBe(true);
            expect(smsEndpoint.state.NormalizedValue).toBe('+15552345678');
            expect(smsEndpoint.state.ValueHash).toBe(sha256('+15552345678'));

            // 9. Transitioning Status to Erased revokes linked principals even if NormalizedValue is not dirty
            linkedPrincipal.IsVerified = true;
            linkedPrincipal.Save.mockClear();
            const eraseStatusOnly = buildEndpoint({
                user: systemUser,
                isSaved: true,
                normalizedValue: null,
                valueHash: sha256('+15551234567'),
                status: 'Erased',
                dirtyFields: new Set(['Status']),
            });
            expect(await eraseStatusOnly.entity.Save()).toBe(true);
            expect(linkedPrincipal.IsVerified).toBe(false);
            expect(linkedPrincipal.Save).toHaveBeenCalledTimes(1);
        } finally {
            isSysSpy.mockRestore();
            superSaveSpy.mockRestore();
        }
    });
});

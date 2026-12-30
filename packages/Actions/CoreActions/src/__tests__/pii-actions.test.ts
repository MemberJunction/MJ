import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { ActionParam, RedactParamsToJSON, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJActionParamEntity } from '@memberjunction/core-entities';
import { AnchorVerbatimSpans, type IPIIDecisionModel, type IPIIRecognizer, type PIIRawCandidate, PIIVault } from '@memberjunction/pii-protection';
import {
    CreateEphemeralAes256GcmCipher,
    EncryptedPIIVaultStorage,
    type EncryptedVaultEnvelope,
    type IEncryptedVaultBackingStore,
    MJPIIInMemoryVaultStorage,
    MJPIIPolicyResolver,
    MJPIIProtectionEngine,
    RedactionModeResolver,
    type RedactionModeRow,
    UserSettingsEncryptedVaultStore,
} from '@memberjunction/pii-protection-mj';
import { DetectPIIAction } from '../custom/security/pii/detect-pii.action.js';
import { RedactTextAction } from '../custom/security/pii/redact-text.action.js';
import { RehydrateRedactedTextAction } from '../custom/security/pii/rehydrate-redacted-text.action.js';
import { ScrubStructuredDataAction } from '../custom/security/pii/scrub-structured-data.action.js';

function makeUser(id: string, roles: string[] = []): UserInfo {
    return {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.org`,
        UserRoles: roles.map((r) => ({ Role: r })),
    } as unknown as UserInfo;
}

function makeParams(
    inputs: Record<string, unknown>,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = contextUser as UserInfo;
    if (provider) {
        params.Provider = provider;
    }
    params.Params = Object.entries(inputs).map(([name, value]) => {
        const p = new ActionParam();
        p.Name = name;
        p.Type = 'Input';
        p.Value = value;
        return p;
    });
    return params;
}

function getOutput(params: RunActionParams, name: string): unknown {
    return params.Params.find((p) => (p.Type === 'Output' || p.Type === 'Both') && p.Name === name)?.Value;
}

const MODE_ROWS: RedactionModeRow[] = [
    {
        ID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
        Name: 'Redact',
        DriverClass: 'RedactPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
        Status: 'Active',
    },
    {
        ID: 'E26B780D-D5E6-4525-BB5D-1FFFE421B781',
        Name: 'Mask',
        DriverClass: 'MaskPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":4}',
        Status: 'Active',
    },
    {
        ID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
        Name: 'Pseudonymize',
        DriverClass: 'PseudonymizePIIRedactionMode',
        IsReversible: true,
        DefaultConfig: '{"UnknownTokenBehavior":"KeepLiteral"}',
        Status: 'Active',
    },
];

describe('PII Protection Core Actions', () => {
    const owner = makeUser('11111111-1111-4111-8111-111111111111');
    const restrictedOtherUser = makeUser('22222222-2222-4222-8222-222222222222');
    const adminUser = makeUser('33333333-3333-4333-8333-333333333333', ['Administrator']);
    let vaultStorage: MJPIIInMemoryVaultStorage;

    beforeEach(() => {
        vaultStorage = new MJPIIInMemoryVaultStorage();
        MJPIIProtectionEngine.Instance.ClearStage2Model();
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: vaultStorage,
            ModeResolver: new RedactionModeResolver({ Loader: async () => MODE_ROWS }),
            PolicyResolver: new MJPIIPolicyResolver(),
        });
    });

    it('Detect PII detects structured PII and leaks ZERO raw PII strings in Findings or Message', async () => {
        const action = new DetectPIIAction();
        expect(action.SupportsAudience).toBe(true);

        const params = makeParams({ Text: 'Contact alice@example.org with SSN 123-45-6789' }, owner);
        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(getOutput(params, 'HasPII')).toBe(true);
        const findings = getOutput(params, 'Findings') as Array<Record<string, unknown>>;
        expect(findings.length).toBeGreaterThanOrEqual(2);
        expect(JSON.stringify(findings)).not.toContain('123-45-6789');
        expect(JSON.stringify(findings)).not.toContain('alice@example.org');
        expect(result.Message).not.toContain('123-45-6789');
        expect(result.Message).not.toContain('alice@example.org');
    });

    it.each([70, -0.1, 'not-a-number', NaN, Infinity, '0.7x', '  ', false])(
        'Detect PII rejects invalid ScoreThreshold %s without reporting a clean result', async ScoreThreshold => {
            const params = makeParams({ Text: 'SSN 219-09-9999 jane@acme.com', ScoreThreshold }, owner);
            expect(await new DetectPIIAction().Run(params)).toMatchObject({
                Success: false, ResultCode: 'INVALID_SCORE_THRESHOLD',
                Message: 'ScoreThreshold must be a finite number between 0 and 1.',
            });
            expect(getOutput(params, 'HasPII')).toBeUndefined();
        }
    );

    it.each([0, 1, '0.70', '', null])('Detect PII accepts a valid or omitted ScoreThreshold %s', async ScoreThreshold => {
        const params = makeParams({ Text: 'jane@acme.com', ScoreThreshold }, owner);
        expect(await new DetectPIIAction().Run(params)).toMatchObject({ Success: true, ResultCode: 'SUCCESS' });
        if (ScoreThreshold !== 1) {
            expect(getOutput(params, 'HasPII')).toBe(true);
        }
    });

    it('Redact Text supports both Mode strings and platform RedactionModeID resolution', async () => {
        const action = new RedactTextAction();
        expect(action.SupportsAudience).toBe(true);

        // Using RedactionModeID for Mask
        const maskParams = makeParams(
            {
                Text: 'SSN is 123-45-6789',
                RedactionModeID: 'e26b780d-d5e6-4525-bb5d-1fffe421b781',
            },
            owner
        );
        const maskResult = await action.Run(maskParams);
        expect(maskResult.Success).toBe(true);
        expect(getOutput(maskParams, 'RedactedText')).toBe('SSN is ***-**-6789');
        expect(getOutput(maskParams, 'VaultID')).toBeNull();
    });

    it('Rehydrate Redacted Text enforces SupportsAudience=false, principal ownership, expiry, AllowedEntityTypes, and zero-PII Message', async () => {
        const redactAction = new RedactTextAction();
        const rehydrateAction = new RehydrateRedactedTextAction();

        // CRITICAL SECURITY GATE: SupportsAudience MUST remain false
        expect(rehydrateAction.SupportsAudience).toBe(false);

        const redactParams = makeParams(
            {
                Text: 'Email alice@example.org and SSN 123-45-6789',
                RedactionModeID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
            },
            owner
        );
        const redactRes = await redactAction.Run(redactParams);
        expect(redactRes.Success).toBe(true);
        const redactedText = String(getOutput(redactParams, 'RedactedText'));
        const vaultID = String(getOutput(redactParams, 'VaultID'));
        expect(redactedText).toContain('[[PII:EMAIL_ADDRESS_1]]');
        expect(redactedText).toContain('[[PII:US_SSN_1]]');

        // 1. Missing ContextUser -> UNAUTHORIZED_USER
        const noUserRes = await rehydrateAction.Run(makeParams({ Text: redactedText, VaultID: vaultID }, undefined));
        expect(noUserRes.Success).toBe(false);
        expect(noUserRes.ResultCode).toBe('UNAUTHORIZED_USER');

        // 2. Different non-admin user -> UNAUTHORIZED_USER
        const crossUserRes = await rehydrateAction.Run(
            makeParams({ Text: redactedText, VaultID: vaultID }, restrictedOtherUser)
        );
        expect(crossUserRes.Success).toBe(false);
        expect(crossUserRes.ResultCode).toBe('UNAUTHORIZED_USER');

        // 3. Owner with AllowedEntityTypes=['EMAIL_ADDRESS'] restores email only, keeps SSN placeholder
        const partialParams = makeParams(
            {
                Text: `${redactedText} and [[PII:PERSON_99]]`,
                VaultID: vaultID,
                AllowedEntityTypes: ['EMAIL_ADDRESS'],
                UnknownTokenBehavior: 'Redact',
            },
            owner
        );
        const partialRes = await rehydrateAction.Run(partialParams);
        expect(partialRes.Success).toBe(true);
        expect(partialRes.ResultCode).toBe('SUCCESS');
        const partialText = String(getOutput(partialParams, 'RehydratedText'));
        expect(partialText).toContain('alice@example.org');
        expect(partialText).not.toContain('123-45-6789');
        expect(partialText).toContain('[REDACTED_UNKNOWN]');
        // ZERO raw PII leaked in ActionResultSimple.Message
        expect(partialRes.Message).not.toContain('alice@example.org');
        expect(partialRes.Message).not.toContain('123-45-6789');

        // 4. Admin role succeeds
        const adminParams = makeParams({ Text: redactedText, VaultID: vaultID }, adminUser);
        const adminRes = await rehydrateAction.Run(adminParams);
        expect(adminRes.Success).toBe(true);
        expect(getOutput(adminParams, 'RehydratedText')).toBe('Email alice@example.org and SSN 123-45-6789');

        // 5. Missing vault -> VAULT_NOT_FOUND
        const missingRes = await rehydrateAction.Run(
            makeParams({ Text: redactedText, VaultID: '00000000-0000-4000-8000-000000000000' }, owner)
        );
        expect(missingRes.Success).toBe(false);
        expect(missingRes.ResultCode).toBe('VAULT_NOT_FOUND');

        // 6. Expired vault -> VAULT_EXPIRED
        const expiredVault = new PIIVault({
            OwnerUserID: owner.ID,
            CreatedAt: Date.now() - 10_000,
            ExpiresAt: Date.now() - 1_000,
        });
        expiredVault.GetOrCreateToken('US_SSN', '123-45-6789');
        await vaultStorage.Save(expiredVault.ExportSnapshot());
        const expiredRes = await rehydrateAction.Run(
            makeParams({ Text: '[[PII:US_SSN_1]]', VaultID: expiredVault.VaultID }, owner)
        );
        expect(expiredRes.Success).toBe(false);
        expect(expiredRes.ResultCode).toBe('VAULT_EXPIRED');
    });

    it('Scrub Structured Data scrubs nested objects respecting AllowPaths, ForceRedactPaths, SkipUUIDValues, and RedactionModeID', async () => {
        const action = new ScrubStructuredDataAction();
        expect(action.SupportsAudience).toBe(true);

        const recordID = '550e8400-e29b-41d4-a716-446655440000';
        const params = makeParams(
            {
                Data: {
                    id: recordID,
                    email: 'alice@example.org',
                    metadata: { contactEmail: 'keep@example.org' },
                    secretNote: 'internal-only',
                },
                RedactionModeID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
                AllowPaths: ['metadata.*'],
                ForceRedactPaths: ['secretNote'],
                SkipUUIDValues: true,
            },
            owner
        );

        const res = await action.Run(params);
        expect(res.Success).toBe(true);
        const scrubbed = getOutput(params, 'ScrubbedData') as Record<string, unknown>;
        expect(scrubbed['id']).toBe(recordID);
        expect(scrubbed['email']).toBe('[REDACTED_EMAIL_ADDRESS]');
        expect((scrubbed['metadata'] as Record<string, unknown>)['contactEmail']).toBe('keep@example.org');
        expect(scrubbed['secretNote']).toBe('[REDACTED_CUSTOM:FORCED_REDACTION]');
        expect(getOutput(params, 'RedactionCount')).toBe(2);
    });

    it('fails with VAULT_STORAGE_NOT_CONFIGURED when PersistVault=true on default unconfigured engine (F-8)', async () => {
        MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();

        const redactAction = new RedactTextAction();
        const redactRes = await redactAction.Run(
            makeParams(
                {
                    Text: 'SSN 123-45-6789',
                    Mode: 'pseudonymize',
                    PersistVault: true,
                },
                owner
            )
        );
        expect(redactRes.Success).toBe(false);
        expect(redactRes.ResultCode).toBe('VAULT_STORAGE_NOT_CONFIGURED');

        const scrubAction = new ScrubStructuredDataAction();
        const scrubRes = await scrubAction.Run(
            makeParams(
                {
                    Data: { ssn: '123-45-6789' },
                    Mode: 'pseudonymize',
                    PersistVault: true,
                },
                owner
            )
        );
        expect(scrubRes.Success).toBe(false);
        expect(scrubRes.ResultCode).toBe('VAULT_STORAGE_NOT_CONFIGURED');
    });

    it('withholds raw Text, Data, AllowList, and RehydratedText from ActionExecutionLog via LogValue=false metadata (F-3)', async () => {
        const metadataPath = resolve(
            process.cwd(),
            '../../../metadata/actions/.pii-protection-actions.json'
        );
        const rawActions = JSON.parse(readFileSync(metadataPath, 'utf8')) as Array<{
            fields: { Name: string };
            relatedEntities: {
                'MJ: Action Params': Array<{
                    fields: { Name: string; Type: string; ValueType: string; LogValue?: boolean };
                    primaryKey: { ID: string };
                }>;
            };
        }>;

        const defsFor = (actionName: string): MJActionParamEntity[] => {
            const entry = rawActions.find((a) => a.fields.Name === actionName);
            expect(entry).toBeDefined();
            return entry!.relatedEntities['MJ: Action Params'].map(
                (p) =>
                    ({
                        ID: p.primaryKey.ID,
                        Name: p.fields.Name,
                        Type: p.fields.Type,
                        ValueType: p.fields.ValueType,
                        LogValue: p.fields.LogValue !== undefined ? p.fields.LogValue : true,
                    }) as unknown as MJActionParamEntity
            );
        };

        const rawEmail = 'secret-patient@example.org';
        const rawSSN = '123-45-6789';
        const personalAllow = 'Dr. Evelyn Carter';

        // 1. Detect PII
        const detectParams = makeParams(
            { Text: `Email ${rawEmail}, SSN ${rawSSN}, Doctor ${personalAllow}`, AllowList: [personalAllow] },
            owner
        );
        await new DetectPIIAction().Run(detectParams);
        const detectLog = RedactParamsToJSON(detectParams.Params, defsFor('Detect PII'));
        expect(detectLog).not.toContain(rawEmail);
        expect(detectLog).not.toContain(rawSSN);
        expect(detectLog).not.toContain(personalAllow);
        expect(detectLog).toContain('"Reason":"ParamLogValueFalse"');

        // 2. Redact Text (Pseudonymize)
        const redactParams = makeParams(
            {
                Text: `Email ${rawEmail}, SSN ${rawSSN}`,
                Mode: 'pseudonymize',
                AllowList: [personalAllow],
            },
            owner
        );
        await new RedactTextAction().Run(redactParams);
        const redactLog = RedactParamsToJSON(redactParams.Params, defsFor('Redact Text'));
        expect(redactLog).not.toContain(rawEmail);
        expect(redactLog).not.toContain(rawSSN);
        expect(redactLog).not.toContain(personalAllow);

        // 3. Rehydrate Redacted Text
        const redactedText = String(getOutput(redactParams, 'RedactedText'));
        const vaultID = String(getOutput(redactParams, 'VaultID'));
        const rehydrateParams = makeParams({ Text: redactedText, VaultID: vaultID }, owner);
        const rehydrateRes = await new RehydrateRedactedTextAction().Run(rehydrateParams);
        expect(rehydrateRes.Success).toBe(true);
        expect(String(getOutput(rehydrateParams, 'RehydratedText'))).toContain(rawEmail);
        const rehydrateLog = RedactParamsToJSON(rehydrateParams.Params, defsFor('Rehydrate Redacted Text'));
        expect(rehydrateLog).not.toContain(rawEmail);
        expect(rehydrateLog).not.toContain(rawSSN);
        expect(rehydrateLog).toContain('"Name":"RehydratedText"');
        expect(rehydrateLog).toContain('"Reason":"ParamLogValueFalse"');

        // 4. Scrub Structured Data
        const scrubParams = makeParams(
            {
                Data: { email: rawEmail, ssn: rawSSN },
                Mode: 'redact',
                AllowList: [personalAllow],
            },
            owner
        );
        await new ScrubStructuredDataAction().Run(scrubParams);
        const scrubLog = RedactParamsToJSON(scrubParams.Params, defsFor('Scrub Structured Data'));
        expect(scrubLog).not.toContain(rawEmail);
        expect(scrubLog).not.toContain(rawSSN);
        expect(scrubLog).not.toContain(personalAllow);
    });

    it('surfaces Stage2Degraded=true on Detect PII, Redact Text, and Scrub Structured Data when Stage 2 degrades (F-4)', async () => {
        MJPIIProtectionEngine.Instance.ClearStage2Model();

        const detectParams = makeParams(
            {
                Text: 'Patient Jane Doe lives in Boston',
                Profile: 'EnterpriseNER',
                EnableStage2: 'Always',
            },
            owner
        );
        const detectRes = await new DetectPIIAction().Run(detectParams);
        expect(detectRes.Success).toBe(true);
        expect(getOutput(detectParams, 'Stage2Used')).toBe(false);
        expect(getOutput(detectParams, 'Stage2Degraded')).toBe(true);
        expect(JSON.parse(detectRes.Message!).Stage2Degraded).toBe(true);

        const redactParams = makeParams(
            {
                Text: 'Patient Jane Doe lives in Boston',
                Profile: 'EnterpriseNER',
                EnableStage2: 'Always',
            },
            owner
        );
        const redactRes = await new RedactTextAction().Run(redactParams);
        expect(redactRes.Success).toBe(true);
        expect(getOutput(redactParams, 'Stage2Degraded')).toBe(true);
        expect(JSON.parse(redactRes.Message!).Stage2Degraded).toBe(true);

        const scrubParams = makeParams(
            {
                Data: { note: 'Patient Jane Doe lives in Boston' },
                Profile: 'EnterpriseNER',
                EnableStage2: 'Always',
            },
            owner
        );
        const scrubRes = await new ScrubStructuredDataAction().Run(scrubParams);
        expect(scrubRes.Success).toBe(true);
        expect(getOutput(scrubParams, 'Stage2Degraded')).toBe(true);
        expect(JSON.parse(scrubRes.Message!).Stage2Degraded).toBe(true);

        // Verify metadata declares Stage2Degraded output param on all 3 actions
        const metadataPath = resolve(process.cwd(), '../../../metadata/actions/.pii-protection-actions.json');
        const rawActions = JSON.parse(readFileSync(metadataPath, 'utf8')) as Array<{
            fields: { Name: string };
            relatedEntities: {
                'MJ: Action Params': Array<{ fields: { Name: string; Type: string } }>;
                'MJ: Action Result Codes': Array<{ fields: { ResultCode: string } }>;
            };
        }>;
        for (const name of ['Detect PII', 'Redact Text', 'Scrub Structured Data']) {
            const actionMeta = rawActions.find((a) => a.fields.Name === name)!;
            expect(
                actionMeta.relatedEntities['MJ: Action Params'].some(
                    (p) => p.fields.Name === 'Stage2Degraded' && p.fields.Type === 'Output'
                )
            ).toBe(true);
        }
        for (const name of ['Detect PII', 'Redact Text', 'Rehydrate Redacted Text', 'Scrub Structured Data']) {
            const actionMeta = rawActions.find((a) => a.fields.Name === name)!;
            expect(
                actionMeta.relatedEntities['MJ: Action Result Codes'].some(
                    (rc) => rc.fields.ResultCode === 'INVALID_ENTITY_TYPE'
                )
            ).toBe(true);
        }
    });

    it('normalizes valid EntityTypes case, rejects unrecognized EntityTypes/AllowedEntityTypes/EntityOperators, and fails on malformed EntityOperators JSON (F-5)', async () => {
        const detectAction = new DetectPIIAction();
        const redactAction = new RedactTextAction();
        const scrubAction = new ScrubStructuredDataAction();
        const rehydrateAction = new RehydrateRedactedTextAction();

        // 1. Unrecognized shorthands ['SSN', 'EMAIL'] MUST fail with INVALID_ENTITY_TYPE (never report SUCCESS with raw text!)
        const badDetect = await detectAction.Run(
            makeParams({ Text: 'SSN 123-45-6789 alice@example.org', EntityTypes: ['SSN', 'EMAIL'] }, owner)
        );
        expect(badDetect.Success).toBe(false);
        expect(badDetect.ResultCode).toBe('INVALID_ENTITY_TYPE');

        const badRedact = await redactAction.Run(
            makeParams({ Text: 'SSN 123-45-6789 alice@example.org', EntityTypes: ['SSN', 'EMAIL'] }, owner)
        );
        expect(badRedact.Success).toBe(false);
        expect(badRedact.ResultCode).toBe('INVALID_ENTITY_TYPE');

        const badScrub = await scrubAction.Run(
            makeParams({ Data: { ssn: '123-45-6789' }, EntityTypes: ['SSN'] }, owner)
        );
        expect(badScrub.Success).toBe(false);
        expect(badScrub.ResultCode).toBe('INVALID_ENTITY_TYPE');

        // 2. Lowercase built-in names ['us_ssn', 'email_address'] normalize and redact properly
        const lowerRedactParams = makeParams(
            { Text: 'SSN 123-45-6789 alice@example.org', EntityTypes: ['us_ssn', 'email_address'] },
            owner
        );
        const lowerRedactRes = await redactAction.Run(lowerRedactParams);
        expect(lowerRedactRes.Success).toBe(true);
        expect(getOutput(lowerRedactParams, 'RedactedText')).toBe('SSN [REDACTED_US_SSN] [REDACTED_EMAIL_ADDRESS]');
        expect(getOutput(lowerRedactParams, 'RedactionCount')).toBe(2);

        // 3. Malformed EntityOperators JSON fails with INVALID_ENTITY_OPERATORS (not silently ignored!)
        const badJsonOps = await redactAction.Run(
            makeParams({ Text: 'SSN 123-45-6789', EntityOperators: '{not valid json' }, owner)
        );
        expect(badJsonOps.Success).toBe(false);
        expect(badJsonOps.ResultCode).toBe('INVALID_ENTITY_OPERATORS');

        // 4. Invalid key in EntityOperators fails with INVALID_ENTITY_TYPE
        const badKeyOps = await redactAction.Run(
            makeParams({ Text: 'SSN 123-45-6789', EntityOperators: { SSN: { Type: 'mask' } } }, owner)
        );
        expect(badKeyOps.Success).toBe(false);
        expect(badKeyOps.ResultCode).toBe('INVALID_ENTITY_TYPE');

        // 5. Lowercase key in EntityOperators normalizes and applies mask operator
        const lowerKeyOpsParams = makeParams(
            { Text: 'SSN 123-45-6789', EntityOperators: '{"us_ssn":{"Type":"mask"}}' },
            owner
        );
        const lowerKeyOpsRes = await redactAction.Run(lowerKeyOpsParams);
        expect(lowerKeyOpsRes.Success).toBe(true);
        expect(getOutput(lowerKeyOpsParams, 'RedactedText')).toBe('SSN ***-**-6789');

        // 6. Rehydrate AllowedEntityTypes rejects unrecognized names and normalizes lowercase names
        const pseudoParams = makeParams(
            { Text: 'Email alice@example.org and SSN 123-45-6789', Mode: 'pseudonymize' },
            owner
        );
        await redactAction.Run(pseudoParams);
        const pseudoText = String(getOutput(pseudoParams, 'RedactedText'));
        const vaultID = String(getOutput(pseudoParams, 'VaultID'));

        const badRehydrate = await rehydrateAction.Run(
            makeParams({ Text: pseudoText, VaultID: vaultID, AllowedEntityTypes: ['EMAIL'] }, owner)
        );
        expect(badRehydrate.Success).toBe(false);
        expect(badRehydrate.ResultCode).toBe('INVALID_ENTITY_TYPE');

        const lowerRehydrateParams = makeParams(
            { Text: pseudoText, VaultID: vaultID, AllowedEntityTypes: ['email_address'] },
            owner
        );
        const lowerRehydrateRes = await rehydrateAction.Run(lowerRehydrateParams);
        expect(lowerRehydrateRes.Success).toBe(true);
        expect(String(getOutput(lowerRehydrateParams, 'RehydratedText'))).toContain('alice@example.org');
        expect(String(getOutput(lowerRehydrateParams, 'RehydratedText'))).not.toContain('123-45-6789');
    });

    it('forwards params.Provider to mode resolver, policy resolver, and vault storage in all four actions (F-7)', async () => {
        const sentinelProvider = { Name: 'TenantScopedProvider' } as unknown as IMetadataProvider;
        const modeResolverProviders: Array<IMetadataProvider | undefined> = [];
        const allowListProviders: Array<IMetadataProvider | undefined> = [];
        const vaultPutProviders: Array<IMetadataProvider | undefined> = [];
        const vaultGetProviders: Array<IMetadataProvider | undefined> = [];

        const envelopes = new Map<string, EncryptedVaultEnvelope>();
        const trackingStore: IEncryptedVaultBackingStore = {
            IsDurable: true,
            Put: async (env, _user, prov) => {
                vaultPutProviders.push(prov);
                envelopes.set(env.VaultID, { ...env });
            },
            Get: async (id, _user, prov) => {
                vaultGetProviders.push(prov);
                const found = envelopes.get(id);
                return found ? { ...found } : undefined;
            },
            Delete: async (id) => envelopes.delete(id),
            SweepExpired: async () => 0,
            Clear: async () => envelopes.clear(),
        };

        const modeResolver = new RedactionModeResolver({
            Loader: async (_user, prov) => {
                modeResolverProviders.push(prov);
                return MODE_ROWS;
            },
        });
        const policyResolver = new MJPIIPolicyResolver({
            ModeResolver: modeResolver,
            AllowListLoader: async (_user, _tenant, prov) => {
                allowListProviders.push(prov);
                return [];
            },
        });
        const storage = new EncryptedPIIVaultStorage({
            EncryptionKeyID: '85B814C8-A01B-4AE3-A252-DC9D54C914C7',
            Cipher: CreateEphemeralAes256GcmCipher(),
            BackingStore: trackingStore,
        });

        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: storage,
            ModeResolver: modeResolver,
            PolicyResolver: policyResolver,
        });

        // 1. Detect PII
        const detectRes = await new DetectPIIAction().Run(
            makeParams({ Text: 'SSN 123-45-6789' }, owner, sentinelProvider)
        );
        expect(detectRes.Success).toBe(true);
        expect(allowListProviders).toContain(sentinelProvider);

        // 2. Redact Text (pseudonymize via RedactionModeID with PersistVault=true forwards provider to durable store)
        const redactParams = makeParams(
            {
                Text: 'SSN 123-45-6789',
                RedactionModeID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
                PersistVault: true,
            },
            owner,
            sentinelProvider
        );
        const redactRes = await new RedactTextAction().Run(redactParams);
        expect(redactRes.Success).toBe(true);
        const vaultID = String(getOutput(redactParams, 'VaultID'));
        expect(modeResolverProviders[0]).toBe(sentinelProvider);
        expect(vaultPutProviders[0]).toBe(sentinelProvider);

        // 3. Scrub Structured Data (pseudonymize via RedactionModeID with PersistVault=true forwards provider to durable store)
        const scrubParams = makeParams(
            {
                Data: { email: 'alice@example.org' },
                RedactionModeID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
                PersistVault: true,
            },
            owner,
            sentinelProvider
        );
        const scrubRes = await new ScrubStructuredDataAction().Run(scrubParams);
        expect(scrubRes.Success).toBe(true);
        expect(modeResolverProviders[1]).toBe(sentinelProvider);
        expect(vaultPutProviders[1]).toBe(sentinelProvider);

        // 3b. PersistVault=false MUST NOT write to the durable backing store (F-6), while still rehydrating in-process
        const ephemRedactParams = makeParams(
            {
                Text: 'SSN 234-56-7890',
                RedactionModeID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
                PersistVault: false,
            },
            owner,
            sentinelProvider
        );
        const ephemRedactRes = await new RedactTextAction().Run(ephemRedactParams);
        expect(ephemRedactRes.Success).toBe(true);
        expect(vaultPutProviders).toHaveLength(2); // Unchanged — zero durable Put for PersistVault=false!
        const ephemVaultID = String(getOutput(ephemRedactParams, 'VaultID'));
        const ephemRehydrateParams = makeParams(
            { Text: String(getOutput(ephemRedactParams, 'RedactedText')), VaultID: ephemVaultID },
            owner,
            sentinelProvider
        );
        const ephemRehydrateRes = await new RehydrateRedactedTextAction().Run(ephemRehydrateParams);
        expect(ephemRehydrateRes.Success).toBe(true);
        expect(getOutput(ephemRehydrateParams, 'RehydratedText')).toBe('SSN 234-56-7890');

        // 4. Rehydrate Redacted Text
        const rehydrateParams = makeParams(
            { Text: String(getOutput(redactParams, 'RedactedText')), VaultID: vaultID },
            owner,
            sentinelProvider
        );
        const rehydrateRes = await new RehydrateRedactedTextAction().Run(rehydrateParams);
        expect(rehydrateRes.Success).toBe(true);
        expect(getOutput(rehydrateParams, 'RehydratedText')).toBe('SSN 123-45-6789');
        expect(vaultGetProviders).toContain(sentinelProvider);
    });

    it('rejects unrecognized EnableStage2 values with INVALID_STAGE2_MODE and normalizes valid case-insensitively (Cycle 4 F-5)', async () => {
        const badDetect = await new DetectPIIAction().Run(
            makeParams({ Text: 'SSN 123-45-6789', EnableStage2: 'Sometimes' }, owner)
        );
        expect(badDetect.Success).toBe(false);
        expect(badDetect.ResultCode).toBe('INVALID_STAGE2_MODE');

        const badRedact = await new RedactTextAction().Run(
            makeParams({ Text: 'SSN 123-45-6789', EnableStage2: 'Maybe' }, owner)
        );
        expect(badRedact.Success).toBe(false);
        expect(badRedact.ResultCode).toBe('INVALID_STAGE2_MODE');

        const badScrub = await new ScrubStructuredDataAction().Run(
            makeParams({ Data: { ssn: '123-45-6789' }, EnableStage2: 'InvalidMode' }, owner)
        );
        expect(badScrub.Success).toBe(false);
        expect(badScrub.ResultCode).toBe('INVALID_STAGE2_MODE');

        const okDetect = await new DetectPIIAction().Run(
            makeParams({ Text: 'SSN 123-45-6789', EnableStage2: 'off' }, owner)
        );
        expect(okDetect.Success).toBe(true);
    });

    it('uses server-keyed HMAC-SHA256 for Redact Text Mode=hash rather than bare unsalted SHA-256 (F-2)', async () => {
        const barePrefix = createHash('sha256').update('123-45-6789').digest('hex').slice(0, 12);
        const hashParams = makeParams({ Text: 'SSN 123-45-6789', Mode: 'hash' }, owner);
        const hashRes = await new RedactTextAction().Run(hashParams);
        expect(hashRes.Success).toBe(true);
        const redacted = String(getOutput(hashParams, 'RedactedText'));
        expect(redacted).toMatch(/^SSN \[HASH:US_SSN:[0-9a-f]{12}\]$/);
        expect(redacted).not.toContain(barePrefix);
    });

    it('preserves profile ScoreThreshold and EnableStage2 defaults when invoked with MCP-style value ?? DefaultValue parameter filling (F-3)', async () => {
        const metadataPath = resolve(process.cwd(), '../../../metadata/actions/.pii-protection-actions.json');
        const rawActions = JSON.parse(readFileSync(metadataPath, 'utf8')) as Array<{
            fields: { Name: string };
            relatedEntities: {
                'MJ: Action Params': Array<{
                    fields: { Name: string; Type: string; DefaultValue?: string | null };
                }>;
                'MJ: Action Result Codes': Array<{
                    fields: { ActionID: string; ResultCode: string; IsSuccess: boolean; Description: string };
                    primaryKey: { ID: string };
                }>;
            };
        }>;

        const detect = rawActions.find(action => action.fields.Name === 'Detect PII');
        expect(detect?.relatedEntities['MJ: Action Result Codes']).toContainEqual(expect.objectContaining({
            fields: {
                ActionID: '@parent:ID', ResultCode: 'INVALID_SCORE_THRESHOLD', IsSuccess: false,
                Description: 'ScoreThreshold must be a finite number between 0 and 1.',
            },
            primaryKey: { ID: '5673AE48-5799-4B9A-9094-09158576A15B' },
        }));

        // Verify metadata omits DefaultValue on ScoreThreshold and EnableStage2 across all 3 actions
        for (const actionName of ['Detect PII', 'Redact Text', 'Scrub Structured Data']) {
            const actionMeta = rawActions.find((a) => a.fields.Name === actionName)!;
            const stage2Param = actionMeta.relatedEntities['MJ: Action Params'].find(
                (p) => p.fields.Name === 'EnableStage2'
            )!;
            expect(stage2Param.fields.DefaultValue).toBeUndefined();
            const thresholdParam = actionMeta.relatedEntities['MJ: Action Params'].find(
                (p) => p.fields.Name === 'ScoreThreshold'
            );
            if (thresholdParam) {
                expect(thresholdParam.fields.DefaultValue).toBeUndefined();
            }
        }

        // Helper reproducing packages/AI/MCPServer/src/Server.ts:1709 (paramsRecord?.[p.Name] ?? p.DefaultValue)
        const makeMcpParams = (actionName: string, callerArgs: Record<string, unknown>): RunActionParams => {
            const actionMeta = rawActions.find((a) => a.fields.Name === actionName)!;
            const runParams = new RunActionParams();
            runParams.ContextUser = owner;
            runParams.Params = actionMeta.relatedEntities['MJ: Action Params'].map((p) => {
                const param = new ActionParam();
                param.Name = p.fields.Name;
                param.Type = (p.fields.Type as 'Input' | 'Output' | 'Both') || 'Input';
                param.Value = callerArgs[p.fields.Name] ?? p.fields.DefaultValue;
                return param;
            });
            return runParams;
        };

        // Stub Stage-2 model returning a PERSON span at 0.67 (above HIPAA 0.65, below StructuredPII 0.70)
        // and tracking whether VerifyCandidates / ExtractSpans were called
        let stage2Calls = 0;
        const stubStage2: IPIIDecisionModel = {
            Name: 'StubStage2ProfileTest',
            SupportsCandidateVerification: true,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            VerifyCandidates: async (cands) => {
                stage2Calls++;
                return cands.map((c) => ({ CandidateIndex: c.CandidateIndex, IsPII: true, Confidence: 0.9 }));
            },
            ExtractSpans: async (req) => {
                stage2Calls++;
                return req.Texts.map((t) =>
                    AnchorVerbatimSpans(t, [{ EntityType: 'PERSON', Value: 'Jane Doe', Score: 0.67 }])
                );
            },
        };
        MJPIIProtectionEngine.Instance.Configure({ Stage2Model: stubStage2 });

        // 1. HIPAA_SafeHarbor via MCP defaults MUST match omitted params on Detect PII (0.67 >= 0.65 -> HasPII: true!)
        const hipaaDirect = makeParams({ Text: 'Patient Jane Doe arrived', Profile: 'HIPAA_SafeHarbor' }, owner);
        const hipaaMcp = makeMcpParams('Detect PII', { Text: 'Patient Jane Doe arrived', Profile: 'HIPAA_SafeHarbor' });
        const hipaaDirectRes = await new DetectPIIAction().Run(hipaaDirect);
        const hipaaMcpRes = await new DetectPIIAction().Run(hipaaMcp);
        expect(hipaaDirectRes.Success).toBe(true);
        expect(hipaaMcpRes.Success).toBe(true);
        expect(getOutput(hipaaDirect, 'HasPII')).toBe(true);
        expect(getOutput(hipaaMcp, 'HasPII')).toBe(true);
        expect(getOutput(hipaaMcp, 'Stage2Used')).toBe(true);
        expect(getOutput(hipaaMcp, 'Stage2Degraded')).toBe(false);

        // 1b. Redact Text & Scrub Structured Data via MCP defaults also preserve HIPAA_SafeHarbor (0.67 redacted, Stage2Used)
        const redactMcp = makeMcpParams('Redact Text', { Text: 'Patient Jane Doe arrived', Profile: 'HIPAA_SafeHarbor' });
        const redactMcpRes = await new RedactTextAction().Run(redactMcp);
        expect(redactMcpRes.Success).toBe(true);
        expect(getOutput(redactMcp, 'RedactedText')).toBe('Patient [REDACTED_PERSON] arrived');

        const scrubMcp = makeMcpParams('Scrub Structured Data', {
            Data: { note: 'Patient Jane Doe arrived' },
            Profile: 'HIPAA_SafeHarbor',
        });
        const scrubMcpRes = await new ScrubStructuredDataAction().Run(scrubMcp);
        expect(scrubMcpRes.Success).toBe(true);
        expect((getOutput(scrubMcp, 'ScrubbedData') as { note: string }).note).toBe(
            'Patient [REDACTED_PERSON] arrived'
        );

        // 2. CredentialsOnly via MCP defaults MUST keep EnableStage2='Off' (0 Stage-2 calls) & ScoreThreshold=0.80
        //    identical to omitting ScoreThreshold and EnableStage2
        stage2Calls = 0;
        const credDirect = makeParams({ Text: 'Note about Jane Doe and token ref 123456789', Profile: 'CredentialsOnly' }, owner);
        const credMcp = makeMcpParams('Detect PII', {
            Text: 'Note about Jane Doe and token ref 123456789',
            Profile: 'CredentialsOnly',
        });
        const credDirectRes = await new DetectPIIAction().Run(credDirect);
        const credMcpRes = await new DetectPIIAction().Run(credMcp);
        expect(credDirectRes.Success).toBe(true);
        expect(credMcpRes.Success).toBe(true);
        expect(getOutput(credDirect, 'HasPII')).toBe(false);
        expect(getOutput(credMcp, 'HasPII')).toBe(false);
        expect(getOutput(credDirect, 'Stage2Used')).toBe(false);
        expect(getOutput(credMcp, 'Stage2Used')).toBe(false);
        expect(stage2Calls).toBe(0);
    });

    it('restores ZERO tokens when Rehydrate Redacted Text receives an empty AllowedEntityTypes list ([] or "[]"), while omitted AllowedEntityTypes restores all (F-4)', async () => {
        const redactAction = new RedactTextAction();
        const rehydrateAction = new RehydrateRedactedTextAction();

        const redactParams = makeParams(
            {
                Text: 'Email alice@example.org and SSN 123-45-6789',
                Mode: 'pseudonymize',
            },
            owner
        );
        const redactRes = await redactAction.Run(redactParams);
        expect(redactRes.Success).toBe(true);
        const redactedText = String(getOutput(redactParams, 'RedactedText'));
        const vaultID = String(getOutput(redactParams, 'VaultID'));

        // 1. Empty array [] -> restores NOTHING (ZERO PII disclosed)
        const emptyArrayParams = makeParams(
            { Text: redactedText, VaultID: vaultID, AllowedEntityTypes: [] },
            owner
        );
        const emptyArrayRes = await rehydrateAction.Run(emptyArrayParams);
        expect(emptyArrayRes.Success).toBe(true);
        expect(getOutput(emptyArrayParams, 'TokensRestoredCount')).toBe(0);
        expect(getOutput(emptyArrayParams, 'RehydratedText')).toBe(redactedText);
        expect(String(getOutput(emptyArrayParams, 'RehydratedText'))).not.toContain('alice@example.org');
        expect(String(getOutput(emptyArrayParams, 'RehydratedText'))).not.toContain('123-45-6789');
        expect(getOutput(emptyArrayParams, 'UnresolvedTokens')).toEqual([
            '[[PII:EMAIL_ADDRESS_1]]',
            '[[PII:US_SSN_1]]',
        ]);

        // 2. Empty JSON array string "[]" -> restores NOTHING (and respects UnknownTokenBehavior='Redact')
        const emptyJsonParams = makeParams(
            {
                Text: redactedText,
                VaultID: vaultID,
                AllowedEntityTypes: '[]',
                UnknownTokenBehavior: 'Redact',
            },
            owner
        );
        const emptyJsonRes = await rehydrateAction.Run(emptyJsonParams);
        expect(emptyJsonRes.Success).toBe(true);
        expect(getOutput(emptyJsonParams, 'TokensRestoredCount')).toBe(0);
        expect(getOutput(emptyJsonParams, 'RehydratedText')).toBe('Email [REDACTED_UNKNOWN] and SSN [REDACTED_UNKNOWN]');
        expect(String(getOutput(emptyJsonParams, 'RehydratedText'))).not.toContain('alice@example.org');
        expect(String(getOutput(emptyJsonParams, 'RehydratedText'))).not.toContain('123-45-6789');

        // 3. Omitted AllowedEntityTypes -> unrestricted, restores both
        const omittedParams = makeParams({ Text: redactedText, VaultID: vaultID }, owner);
        const omittedRes = await rehydrateAction.Run(omittedParams);
        expect(omittedRes.Success).toBe(true);
        expect(getOutput(omittedParams, 'TokensRestoredCount')).toBe(2);
        expect(getOutput(omittedParams, 'RehydratedText')).toBe('Email alice@example.org and SSN 123-45-6789');
    });

    it('refuses EnableStage2=Off with INVALID_STAGE2_MODE for fail-closed/semantic profiles and semantic EntityTypes across Detect PII, Redact Text, and Scrub Structured Data (F-5)', async () => {
        const detectAction = new DetectPIIAction();
        const redactAction = new RedactTextAction();
        const scrubAction = new ScrubStructuredDataAction();

        const rejectedCases: Array<{ Label: string; Profile?: string; EntityTypes?: string[] }> = [
            { Label: 'HIPAA_SafeHarbor', Profile: 'HIPAA_SafeHarbor' },
            { Label: 'EnterpriseNER', Profile: 'EnterpriseNER' },
            { Label: 'PCIDSS', Profile: 'PCIDSS' },
            { Label: 'StructuredPII + semantic PERSON', Profile: 'StructuredPII', EntityTypes: ['PERSON'] },
            { Label: 'Default profile + semantic MRN', EntityTypes: ['MRN'] },
        ];

        for (const tc of rejectedCases) {
            const extra = {
                ...(tc.Profile ? { Profile: tc.Profile } : {}),
                ...(tc.EntityTypes ? { EntityTypes: tc.EntityTypes } : {}),
                EnableStage2: 'Off',
            };

            const dRes = await detectAction.Run(
                makeParams({ Text: 'Patient Jane Doe was admitted', ...extra }, owner)
            );
            expect(dRes.Success, `Detect PII (${tc.Label}) must fail`).toBe(false);
            expect(dRes.ResultCode, `Detect PII (${tc.Label}) code`).toBe('INVALID_STAGE2_MODE');

            const rRes = await redactAction.Run(
                makeParams({ Text: 'Patient Jane Doe was admitted', ...extra }, owner)
            );
            expect(rRes.Success, `Redact Text (${tc.Label}) must fail`).toBe(false);
            expect(rRes.ResultCode, `Redact Text (${tc.Label}) code`).toBe('INVALID_STAGE2_MODE');

            const sRes = await scrubAction.Run(
                makeParams({ Data: { note: 'Patient Jane Doe was admitted' }, ...extra }, owner)
            );
            expect(sRes.Success, `Scrub Structured Data (${tc.Label}) must fail`).toBe(false);
            expect(sRes.ResultCode, `Scrub Structured Data (${tc.Label}) code`).toBe('INVALID_STAGE2_MODE');
        }

        // Stage-1-only profiles (StructuredPII, CredentialsOnly) continue to allow EnableStage2='Off'
        const okStructured = await detectAction.Run(
            makeParams({ Text: 'SSN 123-45-6789', Profile: 'StructuredPII', EnableStage2: 'Off' }, owner)
        );
        expect(okStructured.Success).toBe(true);
        const okCreds = await detectAction.Run(
            makeParams({ Text: 'Plain text', Profile: 'CredentialsOnly', EnableStage2: 'Off' }, owner)
        );
        expect(okCreds.Success).toBe(true);
    });

    it('declares every ResultCode returned by all 4 PII actions in metadata including VAULT_ACCESS_DENIED and VAULT_EXPIRED (Cycle 3 F-4)', async () => {
        const redactAction = new RedactTextAction();
        const scrubAction = new ScrubStructuredDataAction();

        // 1. Runtime proof: both Redact Text and Scrub Structured Data return VAULT_ACCESS_DENIED and VAULT_EXPIRED
        const seedParams = makeParams({ Text: 'Email alice@example.org', Mode: 'pseudonymize' }, owner);
        expect((await redactAction.Run(seedParams)).Success).toBe(true);
        const ownedVaultID = String(getOutput(seedParams, 'VaultID'));

        const redactDenied = await redactAction.Run(
            makeParams({ Text: 'Email bob@example.org', Mode: 'pseudonymize', VaultID: ownedVaultID }, restrictedOtherUser)
        );
        expect(redactDenied.Success).toBe(false);
        expect(redactDenied.ResultCode).toBe('VAULT_ACCESS_DENIED');

        const scrubDenied = await scrubAction.Run(
            makeParams(
                { Data: { email: 'bob@example.org' }, Mode: 'pseudonymize', VaultID: ownedVaultID },
                restrictedOtherUser
            )
        );
        expect(scrubDenied.Success).toBe(false);
        expect(scrubDenied.ResultCode).toBe('VAULT_ACCESS_DENIED');

        const expiredVault = new PIIVault({
            OwnerUserID: owner.ID,
            CreatedAt: Date.now() - 10_000,
            ExpiresAt: Date.now() - 1_000,
        });
        expiredVault.GetOrCreateToken('US_SSN', '123-45-6789');
        await vaultStorage.Save(expiredVault.ExportSnapshot());

        const redactExpired = await redactAction.Run(
            makeParams({ Text: 'Email bob@example.org', Mode: 'pseudonymize', VaultID: expiredVault.VaultID }, owner)
        );
        expect(redactExpired.Success).toBe(false);
        expect(redactExpired.ResultCode).toBe('VAULT_EXPIRED');

        // Re-seed expired vault because load deletes expired entry on first hit
        await vaultStorage.Save(expiredVault.ExportSnapshot());
        const scrubExpired = await scrubAction.Run(
            makeParams(
                { Data: { email: 'bob@example.org' }, Mode: 'pseudonymize', VaultID: expiredVault.VaultID },
                owner
            )
        );
        expect(scrubExpired.Success).toBe(false);
        expect(scrubExpired.ResultCode).toBe('VAULT_EXPIRED');

        // 2. Metadata completeness check: every code each action can return (direct, helper, or HandlePIIActionError)
        //    MUST be declared in metadata/actions/.pii-protection-actions.json with valid uppercase UUID PK & IsSuccess flag.
        const metadataPath = resolve(process.cwd(), '../../../metadata/actions/.pii-protection-actions.json');
        const rawActions = JSON.parse(readFileSync(metadataPath, 'utf8')) as Array<{
            fields: { Name: string };
            primaryKey: { ID: string };
            relatedEntities: {
                'MJ: Action Result Codes': Array<{
                    fields: { ResultCode: string; IsSuccess: boolean };
                    primaryKey: { ID: string };
                }>;
            };
        }>;

        const expectedCodesByAction: Record<string, { File: string; Codes: string[] }> = {
            'Detect PII': {
                File: 'detect-pii.action.ts',
                Codes: [
                    'SUCCESS',
                    'MISSING_TEXT',
                    'INVALID_PROFILE',
                    'INVALID_ENTITY_TYPE',
                    'INVALID_STAGE2_MODE',
                    'STAGE2_FAILED_CLOSED',
                    'OPERATION_FAILED',
                ],
            },
            'Redact Text': {
                File: 'redact-text.action.ts',
                Codes: [
                    'SUCCESS',
                    'MISSING_TEXT',
                    'INVALID_MODE',
                    'INVALID_PROFILE',
                    'INVALID_ENTITY_TYPE',
                    'INVALID_STAGE2_MODE',
                    'INVALID_ENTITY_OPERATORS',
                    'VAULT_ACCESS_DENIED',
                    'VAULT_EXPIRED',
                    'VAULT_STORAGE_NOT_CONFIGURED',
                    'STAGE2_FAILED_CLOSED',
                    'OPERATION_FAILED',
                ],
            },
            'Rehydrate Redacted Text': {
                File: 'rehydrate-redacted-text.action.ts',
                Codes: [
                    'SUCCESS',
                    'MISSING_PARAMS',
                    'INVALID_ENTITY_TYPE',
                    'UNAUTHORIZED_USER',
                    'AUDIENCE_UNSUPPORTED',
                    'VAULT_NOT_FOUND',
                    'VAULT_EXPIRED',
                    'OPERATION_FAILED',
                ],
            },
            'Scrub Structured Data': {
                File: 'scrub-structured-data.action.ts',
                Codes: [
                    'SUCCESS',
                    'MISSING_DATA',
                    'INVALID_MODE',
                    'INVALID_PROFILE',
                    'INVALID_ENTITY_TYPE',
                    'INVALID_STAGE2_MODE',
                    'VAULT_ACCESS_DENIED',
                    'VAULT_EXPIRED',
                    'VAULT_STORAGE_NOT_CONFIGURED',
                    'STAGE2_FAILED_CLOSED',
                    'OPERATION_FAILED',
                ],
            },
        };

        const UPPERCASE_UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
        const seenUUIDs = new Set<string>();
        const piiDir = resolve(process.cwd(), 'src/custom/security/pii');
        const baseSrc = readFileSync(resolve(piiDir, 'base-pii.action.ts'), 'utf8');
        const extractResultCodes = (src: string): string[] => {
            const codes: string[] = [];
            for (const match of src.matchAll(/ResultCode:\s*'([A-Z0-9_]+)'/g)) {
                codes.push(match[1]);
            }
            return codes;
        };
        const baseErrorCodes = extractResultCodes(baseSrc);

        for (const [actionName, spec] of Object.entries(expectedCodesByAction)) {
            const actionMeta = rawActions.find((a) => a.fields.Name === actionName);
            expect(actionMeta, `Metadata entry for '${actionName}' must exist`).toBeDefined();
            const declaredRows = actionMeta!.relatedEntities['MJ: Action Result Codes'];
            const declaredCodes = new Set<string>();

            for (const row of declaredRows) {
                expect(row.primaryKey.ID, `${actionName}.${row.fields.ResultCode} PK must be uppercase UUID`).toMatch(
                    UPPERCASE_UUID
                );
                expect(seenUUIDs.has(row.primaryKey.ID), `Duplicate UUID ${row.primaryKey.ID}`).toBe(false);
                seenUUIDs.add(row.primaryKey.ID);
                expect(
                    declaredCodes.has(row.fields.ResultCode),
                    `Duplicate ResultCode ${row.fields.ResultCode} on ${actionName}`
                ).toBe(false);
                declaredCodes.add(row.fields.ResultCode);
                expect(row.fields.IsSuccess).toBe(row.fields.ResultCode === 'SUCCESS');
            }

            // Every expected code in the action's contract MUST be declared
            for (const code of spec.Codes) {
                expect(declaredCodes.has(code), `${actionName} metadata missing ResultCode '${code}'`).toBe(true);
            }

            // Every literal ResultCode in the action's source file MUST be declared
            const actionSrc = readFileSync(resolve(piiDir, spec.File), 'utf8');
            for (const code of extractResultCodes(actionSrc)) {
                expect(declaredCodes.has(code), `${actionName} source code '${code}' missing from metadata`).toBe(true);
            }

            // For vault+mode actions (Redact Text & Scrub Structured Data), every HandlePIIActionError code must also be declared
            if (actionName === 'Redact Text' || actionName === 'Scrub Structured Data') {
                for (const code of baseErrorCodes) {
                    if (code === 'INVALID_ENTITY_OPERATORS' && actionName === 'Scrub Structured Data') {
                        continue;
                    }
                    expect(declaredCodes.has(code), `${actionName} missing base helper code '${code}'`).toBe(true);
                }
            }
        }
    });

    it('isolates multiple MJ: Redaction Modes sharing MaskPIIRedactionMode in Redact Text EntityOperators and RedactionModeID (Cycle 2 F-1)', async () => {
        const sharedDriverRows: RedactionModeRow[] = [
            ...MODE_ROWS,
            {
                ID: '33333333-4444-4555-8666-777777777771',
                Name: 'Full Mask',
                DriverClass: 'MaskPIIRedactionMode',
                IsReversible: false,
                DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":0}',
                Status: 'Active',
            },
            {
                ID: '33333333-4444-4555-8666-777777777772',
                Name: 'Mask Last4',
                DriverClass: 'MaskPIIRedactionMode',
                IsReversible: false,
                DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":4}',
                Status: 'Active',
            },
        ];
        MJPIIProtectionEngine.Instance.Configure({
            ModeResolver: new RedactionModeResolver({ Loader: async () => sharedDriverRows }),
        });

        const redactAction = new RedactTextAction();

        // 1. RedactionModeID='Full Mask' + EntityOperators PHONE_NUMBER='Mask Last4'
        const p1 = makeParams(
            {
                Text: 'SSN 123-45-4399 Phone 415-555-2671',
                RedactionModeID: 'Full Mask',
                EntityOperators: JSON.stringify({ PHONE_NUMBER: { Type: 'Mask Last4' } }),
            },
            owner
        );
        const r1 = await redactAction.Run(p1);
        expect(r1.Success).toBe(true);
        expect(getOutput(p1, 'RedactedText')).toBe('SSN ***-**-**** Phone ***-***-2671');

        // 2. Both US_SSN='Full Mask' and PHONE_NUMBER='Mask Last4' inside EntityOperators
        const p2 = makeParams(
            {
                Text: 'SSN 123-45-4399 Phone 415-555-2671',
                EntityOperators: JSON.stringify({
                    US_SSN: { Type: 'Full Mask' },
                    PHONE_NUMBER: { Type: 'Mask Last4' },
                }),
            },
            owner
        );
        const r2 = await redactAction.Run(p2);
        expect(r2.Success).toBe(true);
        expect(getOutput(p2, 'RedactedText')).toBe('SSN ***-**-**** Phone ***-***-2671');
    });

    it('redacts runtime CoreEngine.RegisterRecognizer custom types through Redact Text and Scrub Structured Data with RedactionModeID (Cycle 3 F-1)', async () => {
        const badgeRecognizer: IPIIRecognizer = {
            Name: 'ActionBadgeRecognizer',
            EntityType: 'CUSTOM:BADGE',
            Priority: 80,
            PositiveContextWords: ['badge'],
            NegativeContextWords: [],
            ContextBoostDelta: 0.1,
            NegativeContextPenalty: 0,
            Detect(normalizedText: string): PIIRawCandidate[] {
                const hits: PIIRawCandidate[] = [];
                const regex = /\bBDG-\d{6}\b/g;
                let m = regex.exec(normalizedText);
                while (m !== null) {
                    hits.push({
                        Start: m.index,
                        End: m.index + m[0].length,
                        EntityType: 'CUSTOM:BADGE',
                        BaseScore: 0.95,
                        Priority: 80,
                        RecognizerName: 'ActionBadgeRecognizer',
                    });
                    m = regex.exec(normalizedText);
                }
                return hits;
            },
        };

        try {
            MJPIIProtectionEngine.Instance.CoreEngine.RegisterRecognizer(badgeRecognizer);

            const redactAction = new RedactTextAction();
            const redactParams = makeParams(
                {
                    Text: 'Badge BDG-123456 for jane@example.org',
                    RedactionModeID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
                },
                owner
            );
            const redactRes = await redactAction.Run(redactParams);
            expect(redactRes.Success).toBe(true);
            expect(getOutput(redactParams, 'RedactedText')).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]'
            );

            const scrubAction = new ScrubStructuredDataAction();
            const scrubParams = makeParams(
                {
                    Data: { badge: 'Badge BDG-123456', email: 'jane@example.org' },
                    RedactionModeID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
                },
                owner
            );
            const scrubRes = await scrubAction.Run(scrubParams);
            expect(scrubRes.Success).toBe(true);
            expect(getOutput(scrubParams, 'ScrubbedData')).toEqual({
                badge: 'Badge [REDACTED_CUSTOM:BADGE]',
                email: '[REDACTED_EMAIL_ADDRESS]',
            });
        } finally {
            MJPIIProtectionEngine.Instance.Configure({ CoreConfig: { Recognizers: undefined } });
        }
    });

    it('reports OPERATION_FAILED (not VAULT_NOT_FOUND) from Rehydrate Redacted Text when UserSettingsEncryptedVaultStore RunView fails (Cycle 3 F-2)', async () => {
        const failingProvider = {
            RunView: async () => ({ Success: false, Results: [], ErrorMessage: 'Simulated DB connection lost' }),
        } as unknown as IMetadataProvider;

        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: new EncryptedPIIVaultStorage({
                EncryptionKeyID: 'test-key-f2-rehydrate',
                Cipher: CreateEphemeralAes256GcmCipher(),
                BackingStore: new UserSettingsEncryptedVaultStore(),
            }),
        });

        const rehydrateAction = new RehydrateRedactedTextAction();
        const params = makeParams(
            {
                Text: 'Contact [[PII:EMAIL_ADDRESS_1]]',
                VaultID: 'CCCCCCCC-3333-4333-8333-333333333333',
            },
            owner,
            failingProvider
        );

        const res = await rehydrateAction.Run(params);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('OPERATION_FAILED');
        expect(res.ResultCode).not.toBe('VAULT_NOT_FOUND');
        expect(res.Message).toContain('Simulated DB connection lost');
    });

    it('scrubs PII-bearing object keys in Scrub Structured Data and never leaks raw keys into ScrubbedData, TouchedPaths, or Message (Cycle 2 F-1)', async () => {
        const scrubAction = new ScrubStructuredDataAction();
        const rehydrateAction = new RehydrateRedactedTextAction();

        // 1. Exact F-1 repro: email-keyed map with non-PII values
        const mapParams = makeParams(
            {
                Data: { contacts: { 'alice@example.com': 'VIP', 'bob@example.org': 'Lead' } },
                Mode: 'redact',
            },
            owner
        );
        const mapRes = await scrubAction.Run(mapParams);
        expect(mapRes.Success).toBe(true);
        expect(mapRes.ResultCode).toBe('SUCCESS');
        expect(getOutput(mapParams, 'RedactionCount')).toBe(2);
        expect(getOutput(mapParams, 'EntityCounts')).toEqual({ EMAIL_ADDRESS: 2 });
        const scrubbedMap = getOutput(mapParams, 'ScrubbedData') as { contacts: Record<string, string> };
        expect(scrubbedMap).toEqual({
            contacts: {
                '[REDACTED_EMAIL_ADDRESS]': 'VIP',
                '[REDACTED_EMAIL_ADDRESS]_2': 'Lead',
            },
        });
        const mapTouchedPaths = getOutput(mapParams, 'TouchedPaths') as string[];
        expect(mapTouchedPaths).toEqual([
            'contacts.[REDACTED_EMAIL_ADDRESS]',
            'contacts.[REDACTED_EMAIL_ADDRESS]_2',
        ]);
        const mapMessageObj = JSON.parse(mapRes.Message!) as Record<string, unknown>;
        expect(mapMessageObj['TouchedPaths']).toBeUndefined();
        expect(mapMessageObj['TouchedPathCount']).toBe(2);
        expect(JSON.stringify(scrubbedMap)).not.toContain('alice@example.com');
        expect(JSON.stringify(scrubbedMap)).not.toContain('bob@example.org');
        expect(JSON.stringify(mapTouchedPaths)).not.toContain('alice@example.com');
        expect(JSON.stringify(mapTouchedPaths)).not.toContain('bob@example.org');
        expect(mapRes.Message).not.toContain('alice@example.com');
        expect(mapRes.Message).not.toContain('bob@example.org');

        // 2. Exact F-1 repro: PII object key containing PII child leaf
        const nestedParams = makeParams(
            {
                Data: { 'alice@example.com': { ssn: '536-90-4399' } },
                Mode: 'redact',
            },
            owner
        );
        const nestedRes = await scrubAction.Run(nestedParams);
        expect(nestedRes.Success).toBe(true);
        expect(getOutput(nestedParams, 'RedactionCount')).toBe(2);
        expect(getOutput(nestedParams, 'ScrubbedData')).toEqual({
            '[REDACTED_EMAIL_ADDRESS]': { ssn: '[REDACTED_US_SSN]' },
        });
        const nestedTouched = getOutput(nestedParams, 'TouchedPaths') as string[];
        expect(nestedTouched).toEqual(['[REDACTED_EMAIL_ADDRESS]', '[REDACTED_EMAIL_ADDRESS].ssn']);
        const nestedMsg = JSON.parse(nestedRes.Message!) as Record<string, unknown>;
        expect(nestedMsg['TouchedPaths']).toBeUndefined();
        expect(nestedMsg['TouchedPathCount']).toBe(2);
        expect(nestedRes.Message).not.toContain('alice@example.com');
        expect(nestedRes.Message).not.toContain('536-90-4399');

        // 3. Reversible pseudonymize mode vaults keys and allows authorized owner rehydration
        const pseudoParams = makeParams(
            {
                Data: { 'alice@example.com': { ssn: '536-90-4399' } },
                Mode: 'pseudonymize',
            },
            owner
        );
        const pseudoRes = await scrubAction.Run(pseudoParams);
        expect(pseudoRes.Success).toBe(true);
        const vaultID = String(getOutput(pseudoParams, 'VaultID'));
        expect(vaultID).toBeTruthy();
        const pseudoScrubbed = getOutput(pseudoParams, 'ScrubbedData') as Record<string, Record<string, string>>;
        expect(Object.keys(pseudoScrubbed)).toEqual(['[[PII:EMAIL_ADDRESS_1]]']);
        expect(pseudoScrubbed['[[PII:EMAIL_ADDRESS_1]]'].ssn).toBe('[[PII:US_SSN_1]]');
        expect(pseudoRes.Message).not.toContain('alice@example.com');

        const rehydrateParams = makeParams(
            { Text: JSON.stringify(pseudoScrubbed), VaultID: vaultID },
            owner
        );
        const rehydrateRes = await rehydrateAction.Run(rehydrateParams);
        expect(rehydrateRes.Success).toBe(true);
        expect(JSON.parse(String(getOutput(rehydrateParams, 'RehydratedText')))).toEqual({
            'alice@example.com': { ssn: '536-90-4399' },
        });
    });
});

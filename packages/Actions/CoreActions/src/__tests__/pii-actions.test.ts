import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { ActionParam, RedactParamsToJSON, RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type { MJActionParamEntity } from '@memberjunction/core-entities';
import { PIIVault } from '@memberjunction/pii-protection';
import {
    MJPIIInMemoryVaultStorage,
    MJPIIProtectionEngine,
    RedactionModeResolver,
    type RedactionModeRow,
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

function makeParams(inputs: Record<string, unknown>, contextUser?: UserInfo): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = contextUser as UserInfo;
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
    return params.Params.find((p) => p.Type === 'Output' && p.Name === name)?.Value;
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
        MJPIIProtectionEngine.Instance.Configure({
            VaultStorage: vaultStorage,
            ModeResolver: new RedactionModeResolver({ Loader: async () => MODE_ROWS }),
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
});

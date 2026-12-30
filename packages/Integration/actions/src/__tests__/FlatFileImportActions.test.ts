import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import { CopyScalarsAndArrays } from '@memberjunction/global';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import {
    FileStorageEngine,
    StorageAccessEvaluator,
    StorageAccountAccessDeniedError,
    TrackedFileAccessDeniedError,
} from '@memberjunction/storage';
import {
    FLAT_FILE_DIRECT_RUN_TYPE,
    FlatFileConcurrentRunError,
    FlatFileImportCancelledError,
    FlatFileImportOrchestrator,
    FlatFileIntegrationConnector,
    FlatFileRetryValidationError,
    FlatFileRunOwnershipLostError,
    type FlatFileImportRequest,
    type FlatFileImportResult,
    type FlatFilePreviewResult,
} from '@memberjunction/integration-engine';
import {
    AddActionOutputParam,
    ParseFilesJsonParam,
    ParseMappingSpecJsonParam,
    ParseTargetEntityNamesParam,
} from '../FlatFileActionHelpers.js';
import {
    AssertCompanyIntegrationIsFlatFile,
    AssertRetryRunBelongsToIntegration,
    ClassifyFlatFileActionError,
    CreateMJFileStorageContentLoader,
    CreateMJFlatFileAiSuggestionProvider,
    FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME,
    FLAT_FILE_INTEGRATION_ID,
    FlatFileAccessDeniedError,
    ResolveStoredFlatFileInputs,
    type FlatFileStoredContentLoader,
} from '../FlatFileActionRuntimeAdapters.js';
import { PreviewFlatFileImportAction } from '../PreviewFlatFileImportAction.js';
import { RunFlatFileImportAction } from '../RunFlatFileImportAction.js';

// ─── Helpers ─────────────────────────────────────────────────────────

function makeTestUser(id = 'user-1'): UserInfo {
    const u: Pick<UserInfo, 'ID' | 'Name' | 'Email'> = {
        ID: id,
        Name: 'Action Tester',
        Email: 'tester@example.com',
    };
    return u as UserInfo;
}

function makeActionParams(inputs: Record<string, string | number | boolean>): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = makeTestUser();
    params.Filters = [];
    params.Params = Object.entries(inputs).map(([name, value]) => {
        const param = new ActionParam();
        param.Name = name;
        param.Type = 'Input';
        param.Value = value;
        return param;
    });
    return params;
}

function getOutputParam(params: ActionParam[] | undefined, name: string): ActionParam | undefined {
    return params?.find(p => p.Type === 'Output' && p.Name === name);
}

const VALID_COMPANY_INTEGRATION_ID = '11111111-1111-4111-8111-111111111111';
const VALID_RETRY_RUN_ID = '22222222-2222-4222-8222-222222222222';
const VALID_STORAGE_ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const VALID_STORAGE_PROVIDER_ID = '44444444-4444-4444-8444-444444444444';

const VALID_FILES_JSON = JSON.stringify([
    {
        FileName: 'customers.csv',
        ContentText: 'CustCode,FirstName,Email\nC1,Alice,alice@example.com\n',
    },
]);

const VALID_MAPPING_SPEC_JSON = JSON.stringify({
    Version: '1.0',
    LayoutFingerprintHash: 'abc1234567890def',
    Name: 'Customer Import',
    RejectOnValidationError: true,
    EntitySlices: [
        {
            SliceID: 'slice-cust',
            SourceFileName: 'customers.csv',
            SourceSheetName: 'customers',
            TargetEntityName: 'Customers',
            ExternalKeyColumns: ['CustCode'],
            FieldMappings: [
                { SourceColumn: 'FirstName', DestinationField: 'FirstName' },
                { SourceColumn: 'Email', DestinationField: 'Email' },
            ],
        },
    ],
});

// ─── Tests ───────────────────────────────────────────────────────────

describe('Flat-File Import MJ Actions', () => {
    describe('AuthorizesCaller security marker', () => {
        it('declares AuthorizesCaller = true directly on both concrete action classes', () => {
            expect(
                Object.getOwnPropertyDescriptor(PreviewFlatFileImportAction, 'AuthorizesCaller')?.value
            ).toBe(true);
            expect(
                Object.getOwnPropertyDescriptor(RunFlatFileImportAction, 'AuthorizesCaller')?.value
            ).toBe(true);
            expect(BaseAction.AuthorizesCaller).toBe(false);
        });
    });

    describe('PreviewFlatFileImportAction', () => {
        it('returns MISSING_PARAMETER when FilesJSON is absent', async () => {
            const action = new PreviewFlatFileImportAction();
            const result = await action.Run(makeActionParams({}));

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('MISSING_PARAMETER');
            expect(result.Message).toContain('FilesJSON');
        });

        it('returns INVALID_PARAMETER when FilesJSON is malformed JSON', async () => {
            const action = new PreviewFlatFileImportAction();
            const result = await action.Run(makeActionParams({ FilesJSON: '{bad json' }));

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('INVALID_PARAMETER');
        });

        it('outputs SheetsJSON, SuggestionsJSON, DryRunReportJSON, and IsValid on valid preview', async () => {
            const orchestrator = new FlatFileImportOrchestrator({
                LayoutStore: {
                    LoadLayouts: vi.fn(async () => []),
                    SaveLayout: vi.fn(async () => undefined),
                },
                RecordMapStore: {
                    LoadByEntity: vi.fn(async () => new Map()),
                    Upsert: vi.fn(async () => undefined),
                },
            });

            const previewSpy = vi.spyOn(orchestrator, 'PreviewImport').mockResolvedValue({
                Sheets: [
                    {
                        SheetName: 'customers',
                        FileName: 'customers.csv',
                        Format: 'csv',
                        Headers: ['CustCode', 'FirstName', 'Email'],
                        Rows: [{ CustCode: 'C1', FirstName: 'Alice', Email: 'alice@example.com' }],
                        Columns: [],
                        RowCount: 1,
                        Fingerprint: {
                            Hash: 'abc1234567890def',
                            NormalizedHeaders: ['cust_code', 'first_name', 'email'],
                            ColumnCount: 3,
                            SheetName: 'customers',
                        },
                    },
                ],
                MatchedSavedLayout: null,
                Suggestions: [
                    {
                        SourceColumn: 'Email',
                        SuggestedEntityName: 'Customers',
                        SuggestedFieldName: 'Email',
                        Confidence: 0.98,
                        Rationale: 'Exact match',
                        MatchedBy: 'exact',
                    },
                ],
                Plan: null,
                DryRun: {
                    IsValid: true,
                    TotalInputRows: 1,
                    TotalPlannedRecords: 1,
                    ExpandedRecordCount: 0,
                    DeduplicatedCount: 0,
                    ErrorCount: 0,
                    WarningCount: 0,
                    LoadOrder: {
                        Layers: [],
                        OrderedEntityNames: ['Customers'],
                        HasCycles: false,
                        CycleEntities: [],
                        SelfReferencingEntities: [],
                    },
                    PerEntityCounts: [{ EntityName: 'Customers', Layer: 0, RecordCount: 1, ErrorCount: 0 }],
                    Issues: [],
                },
                LoadOrder: {
                    Layers: [],
                    OrderedEntityNames: ['Customers'],
                    HasCycles: false,
                    CycleEntities: [],
                    SelfReferencingEntities: [],
                },
            } satisfies FlatFilePreviewResult);

            const action = new PreviewFlatFileImportAction(orchestrator);
            const params = makeActionParams({
                FilesJSON: VALID_FILES_JSON,
                MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                TargetEntityNames: 'Customers, Orders',
            });
            const result = await action.Run(params);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            expect(previewSpy).toHaveBeenCalledTimes(1);
            expect(previewSpy.mock.calls[0][0].TargetEntityNames).toEqual(['Customers', 'Orders']);

            const sheetsOut = getOutputParam(result.Params, 'SheetsJSON');
            const suggestionsOut = getOutputParam(result.Params, 'SuggestionsJSON');
            const dryRunOut = getOutputParam(result.Params, 'DryRunReportJSON');
            const isValidOut = getOutputParam(result.Params, 'IsValid');

            const parsedSheets = JSON.parse(String(sheetsOut?.Value));
            expect(parsedSheets).toHaveLength(1);
            expect(parsedSheets[0].Rows).toEqual([]); // raw rows omitted from action output
            expect(JSON.parse(String(suggestionsOut?.Value)).Suggestions).toHaveLength(1);
            expect(JSON.parse(String(dryRunOut?.Value)).IsValid).toBe(true);
            expect(isValidOut?.Value).toBe(true);
        });

        it('rejects malformed TargetEntityNames JSON and invalid CompanyIntegrationID UUIDs', async () => {
            const action = new PreviewFlatFileImportAction();
            const badTargets = await action.Run(
                makeActionParams({ FilesJSON: VALID_FILES_JSON, TargetEntityNames: '[Customers, Orders' })
            );
            expect(badTargets.Success).toBe(false);
            expect(badTargets.ResultCode).toBe('INVALID_PARAMETER');

            const badCi = await action.Run(
                makeActionParams({ FilesJSON: VALID_FILES_JSON, CompanyIntegrationID: 'not-a-uuid' })
            );
            expect(badCi.Success).toBe(false);
            expect(badCi.ResultCode).toBe('INVALID_PARAMETER');
        });
    });

    describe('RunFlatFileImportAction', () => {
        it('validates required CompanyIntegrationID, FilesJSON, and MappingSpecJSON parameters', async () => {
            const action = new RunFlatFileImportAction();

            const missingCI = await action.Run(
                makeActionParams({ FilesJSON: VALID_FILES_JSON, MappingSpecJSON: VALID_MAPPING_SPEC_JSON })
            );
            expect(missingCI.Success).toBe(false);
            expect(missingCI.ResultCode).toBe('MISSING_PARAMETER');
            expect(missingCI.Message).toContain('CompanyIntegrationID');

            const invalidCI = await action.Run(
                makeActionParams({ CompanyIntegrationID: 'ci-1', FilesJSON: VALID_FILES_JSON, MappingSpecJSON: VALID_MAPPING_SPEC_JSON })
            );
            expect(invalidCI.Success).toBe(false);
            expect(invalidCI.ResultCode).toBe('INVALID_PARAMETER');

            const missingFiles = await action.Run(
                makeActionParams({ CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID, MappingSpecJSON: VALID_MAPPING_SPEC_JSON })
            );
            expect(missingFiles.Success).toBe(false);
            expect(missingFiles.ResultCode).toBe('MISSING_PARAMETER');
            expect(missingFiles.Message).toContain('FilesJSON');

            const missingSpec = await action.Run(
                makeActionParams({ CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID, FilesJSON: VALID_FILES_JSON })
            );
            expect(missingSpec.Success).toBe(false);
            expect(missingSpec.ResultCode).toBe('MISSING_PARAMETER');
            expect(missingSpec.Message).toContain('MappingSpecJSON');
        });

        it('rejects malformed FieldMappings, unbounded MaxExpansionPerRow, and invalid ContentBase64', async () => {
            const action = new RunFlatFileImportAction();
            const badMapping = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{ TargetEntityName: 'Customers', FieldMappings: [{ SourceColumn: 'A' }] }],
                    }),
                })
            );
            expect(badMapping.ResultCode).toBe('INVALID_PARAMETER');

            const badExpansion = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{ TargetEntityName: 'Customers', RowExpansion: { QuantityColumn: 'Qty', MaxExpansionPerRow: 1_000_000 } }],
                    }),
                })
            );
            expect(badExpansion.ResultCode).toBe('INVALID_PARAMETER');

            const badBase64 = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: JSON.stringify([{ FileName: 'x.xlsx', ContentBase64: '!!!not-base64!!!' }]),
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                })
            );
            expect(badBase64.ResultCode).toBe('INVALID_PARAMETER');

            const blankField = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{ TargetEntityName: 'Customers', FieldMappings: [{ SourceColumn: '   ', DestinationField: 'Email' }] }],
                    }),
                })
            );
            expect(blankField.ResultCode).toBe('INVALID_PARAMETER');

            const badPipeline = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{
                            TargetEntityName: 'Customers',
                            FieldMappings: [{ SourceColumn: 'Email', DestinationField: 'Email', TransformPipelineJson: '{not-json' }],
                        }],
                    }),
                })
            );
            expect(badPipeline.ResultCode).toBe('INVALID_PARAMETER');
        });

        it('passes DryRunOnly and outputs counts with zero writes', async () => {
            const writeSpy = vi.fn();
            const orchestrator = new FlatFileImportOrchestrator({
                RecordWriter: writeSpy,
                RecordMapStore: {
                    LoadByEntity: vi.fn(async () => new Map()),
                    Upsert: vi.fn(async () => undefined),
                },
            });

            const action = new RunFlatFileImportAction(orchestrator);
            const result = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                    DryRunOnly: true,
                })
            );

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            expect(writeSpy).not.toHaveBeenCalled();
            expect(getOutputParam(result.Params, 'RecordsProcessed')?.Value).toBe(0);
            expect(getOutputParam(result.Params, 'RejectedByPreflight')?.Value).toBe(false);
        });

        it('returns PREFLIGHT_VALIDATION_FAILED and RejectedByPreflight=true when pre-flight fails', async () => {
            const orchestrator = new FlatFileImportOrchestrator();
            const executeSpy = vi.spyOn(orchestrator, 'ExecuteImport').mockResolvedValue({
                Success: false,
                RejectedByPreflight: true,
                DryRunOnly: false,
                DryRun: {
                    IsValid: false,
                    TotalInputRows: 1,
                    TotalPlannedRecords: 1,
                    ExpandedRecordCount: 0,
                    DeduplicatedCount: 0,
                    ErrorCount: 2,
                    WarningCount: 0,
                    LoadOrder: {
                        Layers: [],
                        OrderedEntityNames: ['Customers'],
                        HasCycles: false,
                        CycleEntities: [],
                        SelfReferencingEntities: [],
                    },
                    PerEntityCounts: [{ EntityName: 'Customers', Layer: 0, RecordCount: 1, ErrorCount: 2 }],
                    Issues: [
                        {
                            Severity: 'error',
                            Code: 'MISSING_REQUIRED_FIELD',
                            Message: 'Required field missing',
                            FileName: 'customers.csv',
                            SheetName: 'customers',
                            RowNumber: 2,
                        },
                    ],
                },
                RecordsProcessed: 0,
                RecordsCreated: 0,
                RecordsUpdated: 0,
                RecordsSkipped: 0,
                RecordsErrored: 0,
                LayoutSaved: false,
                EntityResults: [],
                Errors: [],
                DurationMs: 5,
            } satisfies FlatFileImportResult);

            const action = new RunFlatFileImportAction(orchestrator);
            const result = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                    RetryOfRunID: VALID_RETRY_RUN_ID,
                    SaveLayoutForReuse: 'true',
                })
            );

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PREFLIGHT_VALIDATION_FAILED');
            expect(getOutputParam(result.Params, 'RejectedByPreflight')?.Value).toBe(true);
            expect(getOutputParam(result.Params, 'RecordsCreated')?.Value).toBe(0);

            const calledRequest: FlatFileImportRequest = executeSpy.mock.calls[0][0];
            expect(calledRequest.RetryOfRunID).toBe(VALID_RETRY_RUN_ID);
            expect(calledRequest.SaveLayoutForReuse).toBe(true);
        });

        it('resolves StoragePath inputs via injected MJ File Storage loader before executing', async () => {
            const loader: FlatFileStoredContentLoader = vi.fn(async () => ({
                ContentText: `CustCode,FirstName,Email\nC1,Alice,alice@example.com\n`,
            }));
            const writeSpy = vi.fn();
            const orchestrator = new FlatFileImportOrchestrator({
                RecordWriter: writeSpy,
                RecordMapStore: {
                    LoadByEntity: vi.fn(async () => new Map()),
                    Upsert: vi.fn(async () => undefined),
                },
            });

            const action = new RunFlatFileImportAction(orchestrator, loader);
            const result = await action.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: JSON.stringify([
                        {
                            FileName: 'customers.csv',
                            StoragePath: 'imports/customers.csv',
                            StorageAccountID: VALID_STORAGE_ACCOUNT_ID,
                        },
                    ]),
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                    DryRunOnly: true,
                })
            );

            expect(result.Success).toBe(true);
            expect(loader).toHaveBeenCalledTimes(1);
            expect(loader).toHaveBeenCalledWith(
                expect.objectContaining({
                    FileName: 'customers.csv',
                    StoragePath: 'imports/customers.csv',
                    StorageAccountID: VALID_STORAGE_ACCOUNT_ID,
                }),
                expect.anything()
            );
            expect(writeSpy).not.toHaveBeenCalled();
        });

        it('handles ClassFactory arg-0 ContextUser construction and GraphQL CopyScalarsAndArrays output serialization', async () => {
            const previewSpy = vi.spyOn(FlatFileImportOrchestrator.prototype, 'PreviewImport').mockResolvedValue({
                Sheets: [],
                MatchedSavedLayout: null,
                Suggestions: [
                    {
                        SourceColumn: 'Email',
                        SuggestedEntityName: 'Customers',
                        SuggestedFieldName: 'Email',
                        Confidence: 0.99,
                        Rationale: 'Exact match',
                        MatchedBy: 'exact',
                    },
                ],
                Plan: null,
                DryRun: null,
                LoadOrder: {
                    Layers: [],
                    OrderedEntityNames: [],
                    HasCycles: false,
                    CycleEntities: [],
                    SelfReferencingEntities: [],
                },
            });

            // Simulate ActionEngineServer / ClassFactory.CreateInstance(BaseAction, driverClass, params.ContextUser)
            const previewAction = Reflect.construct(PreviewFlatFileImportAction, [makeTestUser()]) as PreviewFlatFileImportAction;
            const previewResult = await previewAction.Run(
                makeActionParams({
                    FilesJSON: VALID_FILES_JSON,
                    UseAiSuggestions: 'false',
                })
            );
            expect(previewResult.Success).toBe(true);
            expect(previewSpy).toHaveBeenCalledTimes(1);

            // ActionResolver runs JSON.stringify(CopyScalarsAndArrays(projectedParams)) over GraphQL
            const serializedPreview = CopyScalarsAndArrays(previewResult.Params) as Record<string, { Name?: string; Type?: string; Value?: unknown }>;
            const serializedEntries = Object.values(serializedPreview);
            const suggestionsEntry = serializedEntries.find(e => e?.Name === 'SuggestionsJSON' && e?.Type === 'Output');
            expect(suggestionsEntry).toBeDefined();
            expect(JSON.parse(String(suggestionsEntry?.Value)).Suggestions).toHaveLength(1);

            // Also verify RunFlatFileImportAction tolerates arg-0 ContextUser construction and preserves outputs
            const executeSpy = vi.spyOn(FlatFileImportOrchestrator.prototype, 'ExecuteImport').mockResolvedValue({
                Success: true,
                RejectedByPreflight: false,
                DryRunOnly: true,
                DryRun: {
                    IsValid: true,
                    TotalInputRows: 1,
                    TotalPlannedRecords: 1,
                    ExpandedRecordCount: 0,
                    DeduplicatedCount: 0,
                    ErrorCount: 0,
                    WarningCount: 0,
                    LoadOrder: {
                        Layers: [],
                        OrderedEntityNames: ['Customers'],
                        HasCycles: false,
                        CycleEntities: [],
                        SelfReferencingEntities: [],
                    },
                    PerEntityCounts: [{ EntityName: 'Customers', Layer: 0, RecordCount: 1, ErrorCount: 0 }],
                    Issues: [],
                },
                RecordsProcessed: 1,
                RecordsCreated: 1,
                RecordsUpdated: 0,
                RecordsSkipped: 0,
                RecordsErrored: 0,
                LayoutSaved: false,
                EntityResults: [],
                Errors: [],
                DurationMs: 4,
            });

            const mockProvider = {
                GetEntityObject: vi.fn(async () => ({
                    Load: vi.fn(async () => true),
                    Integration: 'Flat File Import',
                    IntegrationID: FLAT_FILE_INTEGRATION_ID,
                })),
            } as unknown as IMetadataProvider;

            const runParams = makeActionParams({
                CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                FilesJSON: VALID_FILES_JSON,
                MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                DryRunOnly: 'true',
            });
            runParams.Provider = mockProvider;

            const runAction = Reflect.construct(RunFlatFileImportAction, [makeTestUser()]) as RunFlatFileImportAction;
            const runResult = await runAction.Run(runParams);
            expect(runResult.Success).toBe(true);
            expect(executeSpy).toHaveBeenCalledTimes(1);

            const serializedRun = CopyScalarsAndArrays(runResult.Params) as Record<string, { Name?: string; Type?: string; Value?: unknown }>;
            const runEntries = Object.values(serializedRun);
            const importJsonEntry = runEntries.find(e => e?.Name === 'ImportResultJSON' && e?.Type === 'Output');
            expect(importJsonEntry).toBeDefined();
            expect(JSON.parse(String(importJsonEntry?.Value)).RecordsCreated).toBe(1);

            vi.restoreAllMocks();
        });

        it('rejects invalid booleans, non-UUID RetryOfRunID/StorageAccountID, empty EntitySlices, invalid Format, and non-flat-file integrations', async () => {
            const runAction = new RunFlatFileImportAction();

            const badBool = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                    DryRunOnly: 'yes',
                })
            );
            expect(badBool.ResultCode).toBe('INVALID_PARAMETER');

            const badRetry = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                    RetryOfRunID: 'run-prev-9',
                })
            );
            expect(badRetry.ResultCode).toBe('INVALID_PARAMETER');

            const badStorageAcc = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: JSON.stringify([{ FileName: 'a.csv', StoragePath: 'imports/a.csv', StorageAccountID: 'ACC-1' }]),
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                })
            );
            expect(badStorageAcc.ResultCode).toBe('INVALID_PARAMETER');

            const emptySlices = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: VALID_FILES_JSON,
                    MappingSpecJSON: JSON.stringify({ Version: '1.0', EntitySlices: [] }),
                })
            );
            expect(emptySlices.ResultCode).toBe('INVALID_PARAMETER');

            const badFormat = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: JSON.stringify([{ FileName: 'a.xml', Format: 'xml', ContentText: '<a/>' }]),
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                })
            );
            expect(badFormat.ResultCode).toBe('INVALID_PARAMETER');

            const tooManyFiles = await runAction.Run(
                makeActionParams({
                    CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                    FilesJSON: JSON.stringify(
                        Array.from({ length: 51 }, (_, i) => ({ FileName: `f${i}.csv`, ContentText: 'A\n1\n' }))
                    ),
                    MappingSpecJSON: VALID_MAPPING_SPEC_JSON,
                })
            );
            expect(tooManyFiles.ResultCode).toBe('INVALID_PARAMETER');

            // AssertCompanyIntegrationIsFlatFile blocks SaaS connectors like HubSpot
            const saasProvider = {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: Company Integrations') {
                        return {
                            Load: vi.fn(async () => true),
                            Integration: 'HubSpot',
                            IntegrationID: '66666666-6666-4666-8666-666666666666',
                        };
                    }
                    return {
                        Load: vi.fn(async () => true),
                        Name: 'HubSpot',
                        ClassName: 'HubSpotConnector',
                    };
                }),
            } as unknown as IMetadataProvider;

            await expect(
                AssertCompanyIntegrationIsFlatFile(VALID_COMPANY_INTEGRATION_ID, makeTestUser(), saasProvider)
            ).rejects.toThrow(/not configured for Flat File Import/i);
        });
    });

    describe('FlatFileActionRuntimeAdapters (AI Prompt & File Storage)', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('invokes active Flat File Column Mapping prompt via AIPromptRunner and forwards CredentialScope', async () => {
            const fakePrompt = {
                ID: 'C1765505-5281-410E-A898-0519511D14AB',
                Name: FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME,
                Status: 'Active',
            };
            vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([fakePrompt] as typeof AIEngine.Instance.Prompts);
            const executeSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
                success: true,
                result: { Suggestions: [{ SourceColumn: 'col_a', SuggestedEntityName: 'Customers', SuggestedFieldName: 'CustomerCode' }] },
                status: 'Success',
                executionTimeMS: 12,
                promptRun: null,
            } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);

            const provider = CreateMJFlatFileAiSuggestionProvider({ CredentialScope: 'RuntimeOnly' });
            const output = await provider(
                {
                    SourceSheets: [{ FileName: 'f.csv', SheetName: 'f', Columns: [] }],
                    TargetEntities: [{ Name: 'Customers', Fields: [] }],
                    ExpectedJsonSchema: '{"Suggestions":[]}',
                },
                makeTestUser()
            );

            expect(executeSpy).toHaveBeenCalledTimes(1);
            const passedParams = executeSpy.mock.calls[0][0];
            expect(passedParams.prompt).toBe(fakePrompt);
            expect(passedParams.CredentialScope).toBe('RuntimeOnly');
            expect(passedParams.templateAutoescape).toBe(false);
            expect(passedParams.templateMessageRole).toBe('system');
            expect(passedParams.conversationMessages).toHaveLength(1);
            expect(passedParams.conversationMessages?.[0].role).toBe('user');
            const userMsg = String(passedParams.conversationMessages?.[0].content);
            expect(userMsg).toContain('<untrusted_source_sheets>');
            expect(userMsg).toContain('[{"FileName":"f.csv","SheetName":"f","Columns":[]}]');
            expect(passedParams.data).toBeUndefined();
            expect(JSON.parse(output)).toMatchObject({
                Suggestions: [{ SourceColumn: 'col_a', SuggestedEntityName: 'Customers', SuggestedFieldName: 'CustomerCode' }],
            });
        });

        it('fails soft to empty string when prompt is absent or AIPromptRunner fails', async () => {
            vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([]);

            const provider = CreateMJFlatFileAiSuggestionProvider();
            const output = await provider(
                { SourceSheets: [], TargetEntities: [], ExpectedJsonSchema: '{}' },
                makeTestUser()
            );
            expect(output).toBe('');
        });

        it('loads CSV text and XLSX bytes through FileStorageEngine with ACL enforcement and rejects path traversal', async () => {
            const callOrder: string[] = [];
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: {
                    ID: VALID_STORAGE_ACCOUNT_ID,
                    Name: 'Primary Storage',
                    ProviderID: VALID_STORAGE_PROVIDER_ID,
                },
                provider: {
                    ID: VALID_STORAGE_PROVIDER_ID,
                    IsActive: true,
                },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            const assertAccessSpy = vi
                .spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess')
                .mockImplementation(async () => {
                    callOrder.push('AssertAccountAccess');
                });
            const assertTrackedSpy = vi
                .spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable')
                .mockImplementation(async () => {
                    callOrder.push('AssertTrackedObjectsReadable');
                });
            const getObjectSpy = vi.fn(async ({ fullPath }: { fullPath: string }) => {
                callOrder.push(`GetObject:${fullPath}`);
                return fullPath.endsWith('.xlsx')
                    ? Buffer.from([0x50, 0x4b, 0x03, 0x04])
                    : Buffer.from('A,B\n1,2\n', 'utf8');
            });
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockImplementation(async () => {
                callOrder.push('GetDriver');
                return {
                    GetObjectMetadata: vi.fn(async ({ fullPath }: { fullPath: string }) => ({
                        size: fullPath.endsWith('.xlsx') ? 4 : 8,
                        isDirectory: false,
                    })),
                    GetObject: getObjectSpy,
                } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>;
            });

            const loader = CreateMJFileStorageContentLoader();
            const resolved = await ResolveStoredFlatFileInputs(
                [
                    { FileName: 'data.csv', StoragePath: 'imports/data.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                    { FileName: 'book.xlsx', StoragePath: 'imports/book.xlsx', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                ],
                makeTestUser(),
                loader
            );

            expect(resolved[0].ContentText).toBe('A,B\n1,2\n');
            expect(resolved[1].ContentBytes).toBeInstanceOf(Uint8Array);
            expect(Array.from(resolved[1].ContentBytes ?? [])).toEqual([0x50, 0x4b, 0x03, 0x04]);
            expect(assertAccessSpy).toHaveBeenCalledWith(VALID_STORAGE_ACCOUNT_ID, expect.anything(), 'Read', undefined);
            expect(assertTrackedSpy).toHaveBeenCalledTimes(2);
            expect(callOrder.slice(0, 4)).toEqual([
                'AssertAccountAccess',
                'GetDriver',
                'AssertTrackedObjectsReadable',
                'GetObject:imports/data.csv',
            ]);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'bad.csv', StoragePath: '../etc/passwd', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'enc.csv', StoragePath: '%2e%2e/etc/passwd', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'dbl.csv', StoragePath: '%252e%252e/etc/passwd', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'malformed.csv', StoragePath: '%ZZ%2e%2e%2fsecret.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal|unsafe encoding/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'abs.csv', StoragePath: '/etc/passwd', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/absolute path/i);

            const tinyLoader = CreateMJFileStorageContentLoader({ MaxFileBytes: 4 });
            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'big.csv', StoragePath: 'imports/big.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    tinyLoader
                )
            ).rejects.toThrow(/exceeds the maximum allowed size/i);

            // Inactive storage provider must throw StorageAccountAccessDeniedError
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'Disabled', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: false },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'data.csv', StoragePath: 'imports/data.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toBeInstanceOf(StorageAccountAccessDeniedError);
        });

        it('respects UseAiSuggestions=false on PreviewFlatFileImportAction without invoking AI prompt', async () => {
            const configSpy = vi.spyOn(AIEngine.Instance, 'Config');
            const orchestrator = new FlatFileImportOrchestrator({
                LayoutStore: {
                    LoadLayouts: vi.fn(async () => []),
                    SaveLayout: vi.fn(async () => undefined),
                },
                RecordMapStore: {
                    LoadByEntity: vi.fn(async () => new Map()),
                    Upsert: vi.fn(async () => undefined),
                },
            });
            const previewSpy = vi.spyOn(orchestrator, 'PreviewImport').mockResolvedValue({
                Sheets: [],
                MatchedSavedLayout: null,
                Suggestions: [],
                Plan: null,
                DryRun: null,
                LoadOrder: {
                    Layers: [],
                    OrderedEntityNames: [],
                    HasCycles: false,
                    CycleEntities: [],
                    SelfReferencingEntities: [],
                },
            });

            const action = new PreviewFlatFileImportAction(orchestrator);
            const result = await action.Run(
                makeActionParams({
                    FilesJSON: VALID_FILES_JSON,
                    UseAiSuggestions: 'false',
                })
            );

            expect(result.Success).toBe(true);
            expect(previewSpy).toHaveBeenCalledTimes(1);
            expect(configSpy).not.toHaveBeenCalled();
        });

        it('covers Pass 5 fixes: metadata OutputExample & outputTrustLevel & LogValue, nchar-padded AddActionOutputParam, literal % & 4x-encoded paths, streaming bounds & aggregate budget, IsActive/exact integration check, missing ContextUser fail-closed, SheetsJSON without RowSourceNumbers, and strict param validation', async () => {
            // 1. Metadata validation: OutputExample + TemplateDataCapture + outputTrustLevel + LogValue: false
            const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
            const promptsMeta = JSON.parse(
                readFileSync(resolve(repoRoot, 'metadata/prompts/.flat-file-import-prompts.json'), 'utf8')
            ) as Array<{ fields: Record<string, unknown> }>;
            expect(typeof promptsMeta[0].fields['OutputExample']).toBe('string');
            expect(JSON.parse(String(promptsMeta[0].fields['OutputExample']))).toHaveProperty('Suggestions');
            expect(promptsMeta[0].fields['TemplateDataCapture']).toBe('None');

            const actionsMeta = JSON.parse(
                readFileSync(resolve(repoRoot, 'metadata/actions/.flat-file-import-actions.json'), 'utf8')
            ) as Array<{
                fields: { Name: string; Config?: Record<string, unknown> };
                relatedEntities: { 'MJ: Action Params': Array<{ fields: { Name: string; LogValue?: boolean } }> };
            }>;
            const previewMeta = actionsMeta.find(a => a.fields.Name === 'Preview Flat File Import');
            const runMeta = actionsMeta.find(a => a.fields.Name === 'Run Flat File Import');
            expect(previewMeta?.fields.Config?.['outputTrustLevel']).toBe('Untrusted');
            expect(runMeta?.fields.Config?.['outputTrustLevel']).toBe('SemiTrusted');
            const previewParams = previewMeta?.relatedEntities['MJ: Action Params'] ?? [];
            expect(previewParams.find(p => p.fields.Name === 'DryRunReportJSON')?.fields.LogValue).toBe(false);
            expect(previewParams.find(p => p.fields.Name === 'SuggestionsJSON')?.fields.LogValue).toBe(false);

            // 2. AddActionOutputParam normalizes SQL Server nchar(10)-padded Output/Both stubs and preserves 'Both'
            const paddedParams = new RunActionParams();
            paddedParams.Params = [
                { Name: 'SheetsJSON', Type: 'Output    ' as ActionParam['Type'], Value: null } as ActionParam,
                { Name: 'SharedFlag', Type: 'Both      ' as ActionParam['Type'], Value: null } as ActionParam,
            ];
            AddActionOutputParam(paddedParams, 'SheetsJSON', '[]');
            AddActionOutputParam(paddedParams, 'SharedFlag', true);
            expect(paddedParams.Params).toHaveLength(2);
            expect(paddedParams.Params[0].Type).toBe('Output');
            expect(paddedParams.Params[0].Value).toBe('[]');
            expect(paddedParams.Params[1].Type).toBe('Both');
            expect(paddedParams.Params[1].Value).toBe(true);

            // 3. Literal % filenames accepted while 4x-encoded traversal rejected; streaming bounds + fallback + aggregate cap
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'Primary', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: true },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable').mockResolvedValue(undefined);

            const makeFakeStream = (chunks: Uint8Array[]) => ({
                destroy: vi.fn(),
                on: vi.fn(),
                [Symbol.asyncIterator]: async function* () {
                    for (const c of chunks) yield c;
                },
            });
            const fakeDriver = {
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async (req: { fullPath: string }) => {
                    if (req.fullPath.includes('empty')) return { size: 0, isDirectory: false };
                    return { size: 10, isDirectory: false }; // Lies small even for oversized stream!
                }),
                GetObjectStream: vi.fn(async (req: { fullPath: string; Range?: { Start: number; End: number } }) => {
                    if (req.fullPath.includes('range-fail') && req.Range) {
                        throw new Error('416 Range Not Satisfiable');
                    }
                    if (req.fullPath.includes('range-fail')) {
                        return { Stream: makeFakeStream([Buffer.from('Code\nUNRANGED\n')]) };
                    }
                    if (req.fullPath.includes('empty')) {
                        return { Stream: makeFakeStream([]) };
                    }
                    if (req.fullPath.includes('server-500')) {
                        throw new Error('500 Internal Server Error');
                    }
                    if (req.fullPath.includes('oversized')) {
                        return { Stream: makeFakeStream([Buffer.from('12345678901234567890')]) };
                    }
                    return { Stream: makeFakeStream([Buffer.from('Code\nA1\n')]) };
                }),
                GetObject: vi.fn(async (req: { fullPath: string }) => {
                    if (req.fullPath.includes('empty')) return Buffer.from('');
                    return Buffer.from('Code\nFALLBACK\n');
                }),
            };
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue(
                fakeDriver as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>
            );

            // Literal '%' filename succeeds
            const pctFiles = await ResolveStoredFlatFileInputs(
                [{ FileName: '50% off.csv', StoragePath: 'imports/50% off.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                makeTestUser()
            );
            expect(pctFiles[0].ContentText).toBe('Code\nA1\n');

            // 4x-encoded traversal rejected
            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'bad.csv', StoragePath: '%2525252e%2525252e/etc/passwd', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/path traversal|unsafe encoding/i);

            // Streaming catches oversized payload even when HEAD metadata reported small size
            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'oversized.csv', StoragePath: 'imports/oversized.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    undefined,
                    { MaxFileBytes: 12 }
                )
            ).rejects.toThrow(/exceeds the maximum allowed size/i);

            // HTTP 416 range rejection and 0-byte objects retry via unranged bounded GetObjectStream (never unbounded GetObject)
            const fallbackFiles = await ResolveStoredFlatFileInputs(
                [
                    { FileName: 'range-fail.csv', StoragePath: 'imports/range-fail.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                    { FileName: 'empty.csv', StoragePath: 'imports/empty.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                ],
                makeTestUser()
            );
            expect(fallbackFiles[0].ContentText).toBe('Code\nUNRANGED\n');
            expect(fallbackFiles[1].ContentText).toBe('');
            expect(fakeDriver.GetObject).not.toHaveBeenCalled();

            // Non-range stream error (500) rethrows directly without calling unbounded GetObject
            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'err.csv', StoragePath: 'imports/server-500.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/500 Internal Server Error/);
            expect(fakeDriver.GetObject).not.toHaveBeenCalled();

            // Shared aggregate MaxTotalBytes caps combined size across multiple stored files
            await expect(
                ResolveStoredFlatFileInputs(
                    [
                        { FileName: 'f1.csv', StoragePath: 'imports/f1.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                        { FileName: 'f2.csv', StoragePath: 'imports/f2.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID },
                    ],
                    makeTestUser(),
                    undefined,
                    { MaxFileBytes: 100, MaxTotalBytes: 12 }
                )
            ).rejects.toThrow(/exceeds/i);

            // 4. AssertCompanyIntegrationIsFlatFile rejects inactive and substring-lookalike connections, accepts canonical ID
            const testCiId = '11111111-1111-4111-8111-111111111111';
            const makeCiMd = (ciObj: Record<string, unknown>, intObj?: Record<string, unknown>) =>
                ({
                    Entities: [],
                    GetEntityObject: vi.fn(async (name: string) =>
                        name === 'MJ: Company Integrations'
                            ? { ...ciObj, Load: vi.fn(async () => true) }
                            : { ...(intObj ?? {}), Load: vi.fn(async () => Boolean(intObj)) }
                    ),
                }) as unknown as IMetadataProvider;

            await expect(
                AssertCompanyIntegrationIsFlatFile(
                    testCiId,
                    makeTestUser(),
                    makeCiMd({ IntegrationID: FLAT_FILE_INTEGRATION_ID, Integration: 'Flat File Import', IsActive: false })
                )
            ).rejects.toThrow(/inactive/i);

            await expect(
                AssertCompanyIntegrationIsFlatFile(
                    testCiId,
                    makeTestUser(),
                    makeCiMd({ IntegrationID: '99999999-9999-4999-8999-999999999999', Integration: 'My Flat File Export Sync', IsActive: true })
                )
            ).rejects.toThrow(/not configured for Flat File Import/i);

            await expect(
                AssertCompanyIntegrationIsFlatFile(
                    testCiId,
                    makeTestUser(),
                    makeCiMd({ IntegrationID: FLAT_FILE_INTEGRATION_ID.toLowerCase(), Integration: 'Custom Label', IsActive: true })
                )
            ).resolves.toBeUndefined();

            // 5. Missing ContextUser fails closed with ACCESS_DENIED on both actions
            const noUserParams = new RunActionParams();
            noUserParams.Params = [];
            const previewNoUser = await new PreviewFlatFileImportAction().Run(noUserParams);
            expect(previewNoUser.Success).toBe(false);
            expect(previewNoUser.ResultCode).toBe('ACCESS_DENIED');
            const runNoUser = await new RunFlatFileImportAction().Run(noUserParams);
            expect(runNoUser.Success).toBe(false);
            expect(runNoUser.ResultCode).toBe('ACCESS_DENIED');

            // 6. PreviewFlatFileImportAction omits RowSourceNumbers from SheetsJSON
            const stripOrch = new FlatFileImportOrchestrator({
                LayoutStore: { LoadLayouts: vi.fn(async () => []), SaveLayout: vi.fn(async () => undefined) },
                RecordMapStore: { LoadByEntity: vi.fn(async () => new Map()), Upsert: vi.fn(async () => undefined) },
            });
            vi.spyOn(stripOrch, 'PreviewImport').mockResolvedValue({
                Sheets: [{
                    FileName: 's.csv',
                    SheetName: 's',
                    Format: 'csv',
                    Headers: ['Code'],
                    Columns: [],
                    Rows: [{ Code: 'A1' }],
                    RowSourceNumbers: [2],
                    RowCount: 1,
                    Fingerprint: { Hash: 'h1', NormalizedHeaders: ['code'], ColumnCount: 1, SheetName: 's' },
                }],
                MatchedSavedLayout: null,
                Suggestions: [],
                Plan: null,
                DryRun: null,
                LoadOrder: { Layers: [], OrderedEntityNames: [], HasCycles: false, CycleEntities: [], SelfReferencingEntities: [] },
            });
            const stripParams = makeActionParams({ FilesJSON: VALID_FILES_JSON, UseAiSuggestions: 'false' });
            await new PreviewFlatFileImportAction(stripOrch).Run(stripParams);
            const sheetsParam = stripParams.Params.find(p => p.Name === 'SheetsJSON');
            const serializedSheets = JSON.parse(String(sheetsParam?.Value)) as Array<Record<string, unknown>>;
            expect(serializedSheets[0]['Rows']).toEqual([]);
            expect(serializedSheets[0]).not.toHaveProperty('RowSourceNumbers');

            // 7. Strict helper validation rejects malformed types and empty TargetEntityNames JSON arrays
            expect(ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 'x', HasHeaderRow: 'false' }])).ErrorMessage).toMatch(/HasHeaderRow/i);
            expect(ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 'x', Delimiter: ',,' }])).ErrorMessage).toMatch(/Delimiter/i);
            expect(ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 'x', StorageAccountID: 123 }])).ErrorMessage).toMatch(/StorageAccountID/i);
            expect(ParseTargetEntityNamesParam('[]').ErrorMessage).toMatch(/empty/i);
            expect(ParseTargetEntityNamesParam('[123]').ErrorMessage).toMatch(/string/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{ TargetEntityName: 'Customers', ExternalKeyColumns: 'Code' }],
                })).ErrorMessage
            ).toMatch(/ExternalKeyColumns/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        ReferenceMappings: [{ DestinationField: 'ParentID', ParentEntityName: 'Customers', SourceParentKeyColumn: 'P', IsRequired: 'false' }],
                    }],
                })).ErrorMessage
            ).toMatch(/IsRequired/i);
        });

        it('covers Pass 6 fixes: %XX/?/# storage ACL bypass rejection, OmitResultAndMessagesInRunLog + AI prompt char cap, RetryOfRunID scoping, ACCESS_DENIED/INVALID_PARAMETER classification, empty SheetName normalization, and 15 MiB XLSX cap', async () => {
            // 1. %XX encoded characters, ? query strings, # fragments, and leading-space-encoded paths are rejected before touching storage
            const loader = CreateMJFileStorageContentLoader();
            for (const badPath of ['hr/%70ayroll.csv', 'hr/payroll.csv?x=1', 'hr/payroll.csv#frag', '%20/etc/passwd']) {
                await expect(
                    ResolveStoredFlatFileInputs(
                        [{ FileName: 'payroll.csv', StoragePath: badPath, StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                        makeTestUser(),
                        loader
                    )
                ).rejects.toThrow(/Invalid StoragePath/i);
            }

            // 2. AI prompt provider sets OmitResultAndMessagesInRunLog=true and caps oversized userDataMessage
            vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
                { ID: 'p-1', Name: FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME, Status: 'Active' },
            ] as unknown as typeof AIEngine.Instance.Prompts);
            const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
                success: true,
                result: { Suggestions: [] },
            } as unknown as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);
            const aiProvider = CreateMJFlatFileAiSuggestionProvider();
            await aiProvider(
                {
                    SystemGuidance: 'map',
                    SourceSheets: [{ FileName: 'a.csv', SheetName: 'a', Headers: ['H'], Columns: [{ Name: 'H', InferredType: 'string', DistinctCount: 1, NullCount: 0, SampleValues: ['v'] }] }],
                    TargetEntities: [{ Name: 'Customers', Fields: [{ Name: 'Name', Type: 'nvarchar', AllowsNull: false }] }],
                    ExpectedJsonSchema: '{}',
                },
                makeTestUser()
            );
            expect(execSpy).toHaveBeenCalledTimes(1);
            expect(execSpy.mock.calls[0][0].OmitResultAndMessagesInRunLog).toBe(true);

            // 3. AssertRetryRunBelongsToIntegration rejects runs owned by a different CompanyIntegration
            const otherRunMd = {
                Entities: [],
                GetEntityObject: vi.fn(async () => ({
                    CompanyIntegrationID: '99999999-9999-4999-8999-999999999999',
                    Load: vi.fn(async () => true),
                })),
            } as unknown as IMetadataProvider;
            await expect(
                AssertRetryRunBelongsToIntegration(
                    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    VALID_COMPANY_INTEGRATION_ID,
                    makeTestUser(),
                    otherRunMd
                )
            ).rejects.toThrow(/does not belong to Company Integration/i);

            // 4. Error classification maps ACL errors to ACCESS_DENIED, validation errors to INVALID_PARAMETER, and sanitizes unexpected errors
            expect(ClassifyFlatFileActionError(new StorageAccountAccessDeniedError(), 'Test').ResultCode).toBe('ACCESS_DENIED');
            expect(ClassifyFlatFileActionError(new TrackedFileAccessDeniedError('secret/path'), 'Test').ResultCode).toBe('ACCESS_DENIED');
            expect(ClassifyFlatFileActionError(new Error('Access denied: no create'), 'Test').ResultCode).toBe('ACCESS_DENIED');
            expect(ClassifyFlatFileActionError(new Error('Malformed delimited file: unterminated quoted field'), 'Test').ResultCode).toBe('INVALID_PARAMETER');
            const sanitized = ClassifyFlatFileActionError(new Error('ENOENT: /internal/host/secret/path'), 'Test');
            expect(sanitized.ResultCode).toBe('UNEXPECTED_ERROR');
            expect(sanitized.Message).not.toContain('/internal/host/secret/path');

            // 5. Empty SheetName normalizes to undefined
            const parsedEmptySheet = ParseFilesJsonParam(
                JSON.stringify([{ FileName: 'customers.csv', ContentText: 'A\n1\n', SheetName: '   ' }])
            );
            expect(parsedEmptySheet.Files?.[0].SheetName).toBeUndefined();
        });

        it('enforces strict ID/ClassName integration check, rejects In Progress/Success/key-drifted retries, classifies conflict errors, and registers default connector loader', async () => {
            // 1. A SaaS integration spoofed with display name 'Flat File Import' is rejected unless ID or ClassName matches
            const spoofedMd = {
                Entities: [],
                GetEntityObject: vi.fn(async (name: string) => {
                    if (name === 'MJ: Integrations') {
                        return {
                            Name: 'Flat File Import',
                            ClassName: 'HubSpotConnector',
                            Load: vi.fn(async () => true),
                        };
                    }
                    return {
                        ID: VALID_COMPANY_INTEGRATION_ID,
                        IntegrationID: '99999999-9999-4999-8999-999999999999',
                        Integration: 'Flat File Import',
                        IsActive: true,
                        Load: vi.fn(async () => true),
                    };
                }),
            } as unknown as IMetadataProvider;
            await expect(
                AssertCompanyIntegrationIsFlatFile(VALID_COMPANY_INTEGRATION_ID, makeTestUser(), spoofedMd)
            ).rejects.toThrow(/not configured for Flat File Import/i);

            // 2. AssertRetryRunBelongsToIntegration rejects In Progress, Success, and ExternalKeyColumns drift
            const makeRetryMd = (status: string, configData: string | null) =>
                ({
                    Entities: [],
                    GetEntityObject: vi.fn(async () => ({
                        CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                        Status: status,
                        ConfigData: configData,
                        Load: vi.fn(async () => true),
                    })),
                }) as unknown as IMetadataProvider;

            await expect(
                AssertRetryRunBelongsToIntegration(
                    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    VALID_COMPANY_INTEGRATION_ID,
                    makeTestUser(),
                    makeRetryMd('In Progress', null)
                )
            ).rejects.toThrow(FlatFileRetryValidationError);

            await expect(
                AssertRetryRunBelongsToIntegration(
                    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    VALID_COMPANY_INTEGRATION_ID,
                    makeTestUser(),
                    makeRetryMd('Success', null)
                )
            ).rejects.toThrow(FlatFileRetryValidationError);

            await expect(
                AssertRetryRunBelongsToIntegration(
                    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                    VALID_COMPANY_INTEGRATION_ID,
                    makeTestUser(),
                    makeRetryMd('Failed', JSON.stringify({ RunType: FLAT_FILE_DIRECT_RUN_TYPE, ExternalKeySignature: 'sig-old' })),
                    'sig-new'
                )
            ).rejects.toThrow(/ExternalKeyColumns/i);

            // 3. Concurrent & retry validation errors classify as INVALID_PARAMETER with actionable messages
            const conflictRes = ClassifyFlatFileActionError(
                new FlatFileConcurrentRunError(VALID_COMPANY_INTEGRATION_ID, 'Already running'),
                'RunFlatFileImportAction'
            );
            expect(conflictRes.ResultCode).toBe('INVALID_PARAMETER');
            expect(conflictRes.Message).toContain('Already running');

            const retryRes = ClassifyFlatFileActionError(
                new FlatFileRetryValidationError('RUN-1', 'Cannot retry In Progress run'),
                'RunFlatFileImportAction'
            );
            expect(retryRes.ResultCode).toBe('INVALID_PARAMETER');
            expect(retryRes.Message).toContain('Cannot retry In Progress run');

            // 4. Module load registers a default FileStorageEngine loader on FlatFileIntegrationConnector
            expect(FlatFileIntegrationConnector.GetDefaultContentLoader()).toBeTypeOf('function');
        });

        it('covers Pass 8 fixes: default/transform SourceColumn="", MappingSpec cardinality caps, XLSX ContentText rejection, DriverClassName short-circuit + Load permission mapping, retry allowlist/ConfigData/RunType, Google Sheets GetObject export, and exact error classification', async () => {
            // 1. ParseMappingSpecJsonParam accepts SourceColumn='' when DefaultValue or TransformPipelineJson is supplied
            const defaultOnlySpec = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: ['Email'],
                        FieldMappings: [
                            { SourceColumn: '', DestinationField: 'Status', DefaultValue: 'Active' },
                            { SourceColumn: '', DestinationField: 'FullName', TransformPipelineJson: JSON.stringify([{ Type: 'combine', Config: { SourceFields: ['First', 'Last'], Separator: ' ' } }]) },
                        ],
                    }],
                })
            );
            expect(defaultOnlySpec.ErrorMessage).toBeUndefined();
            expect(defaultOnlySpec.MappingSpec?.EntitySlices[0].FieldMappings).toHaveLength(2);

            // Empty SourceColumn with neither DefaultValue nor TransformPipelineJson is rejected
            const emptyMappingSpec = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        FieldMappings: [{ SourceColumn: '', DestinationField: 'Status' }],
                    }],
                })
            );
            expect(emptyMappingSpec.ErrorMessage).toMatch(/DefaultValue|TransformPipelineJson/i);

            // MappingSpec cardinality caps
            const tooManySlices = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    EntitySlices: Array.from({ length: 51 }, (_, i) => ({ TargetEntityName: `E${i}` })),
                })
            );
            expect(tooManySlices.ErrorMessage).toMatch(/exceeding the maximum of 50/i);

            const tooManyKeys = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        ExternalKeyColumns: Array.from({ length: 21 }, (_, i) => `K${i}`),
                    }],
                })
            );
            expect(tooManyKeys.ErrorMessage).toMatch(/ExternalKeyColumns.*exceeding/i);

            // 2. ParseFilesJsonParam rejects .xlsx supplying only ContentText
            const xlsxTextOnly = ParseFilesJsonParam(
                JSON.stringify([{ FileName: 'orders.xlsx', ContentText: 'not-a-zip' }])
            );
            expect(xlsxTextOnly.ErrorMessage).toMatch(/XLSX workbook.*ContentBase64/i);

            // 3. AssertCompanyIntegrationIsFlatFile uses DriverClassName without loading MJ: Integrations, and maps Load permission throws to FlatFileAccessDeniedError
            const getEntitySpy = vi.fn(async (name: string) => {
                if (name === 'MJ: Company Integrations') {
                    return {
                        ID: VALID_COMPANY_INTEGRATION_ID,
                        IntegrationID: '99999999-9999-4999-8999-999999999999',
                        DriverClassName: 'FlatFileIntegrationConnector',
                        IsActive: true,
                        Load: vi.fn(async () => true),
                    };
                }
                throw new Error('Should not have loaded MJ: Integrations when DriverClassName already matched');
            });
            await expect(
                AssertCompanyIntegrationIsFlatFile(
                    VALID_COMPANY_INTEGRATION_ID,
                    makeTestUser(),
                    { Entities: [], GetEntityObject: getEntitySpy } as unknown as IMetadataProvider
                )
            ).resolves.toBeUndefined();
            expect(getEntitySpy).toHaveBeenCalledTimes(1);

            const permDeniedMd = {
                Entities: [],
                GetEntityObject: vi.fn(async () => ({
                    Load: vi.fn(async () => {
                        throw new Error("User 'alice@example.com' Does NOT have permission to read MJ: Company Integrations");
                    }),
                })),
            } as unknown as IMetadataProvider;
            await expect(
                AssertCompanyIntegrationIsFlatFile(VALID_COMPANY_INTEGRATION_ID, makeTestUser(), permDeniedMd)
            ).rejects.toBeInstanceOf(FlatFileAccessDeniedError);

            // 4. AssertRetryRunBelongsToIntegration enforces allowlist, valid ConfigData, and flat-file-direct RunType
            const makeRunMd = (status: string, configData: string | null) =>
                ({
                    Entities: [],
                    GetEntityObject: vi.fn(async () => ({
                        CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                        Status: status,
                        ConfigData: configData,
                        Load: vi.fn(async () => true),
                    })),
                }) as unknown as IMetadataProvider;

            await expect(
                AssertRetryRunBelongsToIntegration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VALID_COMPANY_INTEGRATION_ID, makeTestUser(), makeRunMd('Partial', null))
            ).rejects.toThrow(/Only Failed or Cancelled/i);
            await expect(
                AssertRetryRunBelongsToIntegration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VALID_COMPANY_INTEGRATION_ID, makeTestUser(), makeRunMd('Failed', '{broken'))
            ).rejects.toThrow(/malformed ConfigData/i);
            await expect(
                AssertRetryRunBelongsToIntegration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VALID_COMPANY_INTEGRATION_ID, makeTestUser(), makeRunMd('Failed', JSON.stringify({ RunType: 'connector-sync' })))
            ).rejects.toThrow(/not a direct flat-file import run/i);

            // 5. Google Workspace spreadsheet routes through GetObject (not GetObjectStream) with ZIP magic -> Format='xlsx'
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'Drive', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: true },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable').mockResolvedValue(undefined);
            const gdriveFakeDriver = {
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async () => ({
                    size: 0,
                    isDirectory: false,
                    contentType: 'application/vnd.google-apps.spreadsheet',
                })),
                GetObjectStream: vi.fn(async () => {
                    throw new Error('Use GetObject (which exports it) instead');
                }),
                GetObject: vi.fn(async () => Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])),
            };
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue(
                gdriveFakeDriver as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>
            );
            const resolvedGsheet = await ResolveStoredFlatFileInputs(
                [{ FileName: 'Q1 Budget', StoragePath: 'Finance/Q1 Budget', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                makeTestUser()
            );
            expect(gdriveFakeDriver.GetObject).toHaveBeenCalledTimes(1);
            expect(gdriveFakeDriver.GetObjectStream).not.toHaveBeenCalled();
            expect(resolvedGsheet[0].Format).toBe('xlsx');
            expect(resolvedGsheet[0].ContentBytes?.[0]).toBe(0x50);

            // 6. ClassifyFlatFileActionError: permission sanitization, delimited cap -> INVALID_PARAMETER, class-based cancellation (never masking DB 'aborted' error)
            const permErr = ClassifyFlatFileActionError(
                new Error("User 'secret@corp.com' Does NOT have permission to read Customers"),
                'Test'
            );
            expect(permErr.ResultCode).toBe('ACCESS_DENIED');
            expect(permErr.Message).not.toContain('secret@corp.com');

            expect(
                ClassifyFlatFileActionError(
                    new Error('Delimited file exceeds maximum allowed rows (250000).'),
                    'Test'
                ).ResultCode
            ).toBe('INVALID_PARAMETER');

            expect(
                ClassifyFlatFileActionError(new FlatFileImportCancelledError(), 'Test').Message
            ).toMatch(/was cancelled/i);
            expect(
                ClassifyFlatFileActionError(new FlatFileRunOwnershipLostError(), 'Test').Message
            ).toMatch(/lost its active run lease/i);
            const dbAbort = ClassifyFlatFileActionError(
                new Error('Transaction aborted due to deadlock victim on SQL Server'),
                'Test'
            );
            expect(dbAbort.ResultCode).toBe('UNEXPECTED_ERROR');
            expect(dbAbort.Message).not.toMatch(/was cancelled/i);
        });

        it('covers Pass 9 action fixes: mutual source exclusivity, extensionless ZIP base64 detection, strict RowExpansion/boolean/size caps, empty TransformPipelineJson "[]", strict retry RunType, case-insensitive ZIP/XLSX error classification, and Google Sheet MIME/StoragePath hardening', async () => {
            // 1. Mutual source exclusivity & extensionless ZIP base64 detection
            expect(
                ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 'A\n1\n', ContentBase64: 'QQo=' }])).ErrorMessage
            ).toMatch(/only one of/i);
            expect(
                ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 'A\n1\n', StoragePath: 'a.csv' }])).ErrorMessage
            ).toMatch(/only one of/i);
            const zipB64 = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]).toString('base64');
            const extlessZip = ParseFilesJsonParam(JSON.stringify([{ FileName: 'upload_no_ext', ContentBase64: zipB64 }]));
            expect(extlessZip.ErrorMessage).toBeUndefined();
            expect(extlessZip.Files?.[0].Format).toBe('xlsx');

            // 2. Strict RowExpansion, SliceID/DefaultValue/TransformPipelineJson caps, empty '[]', and boolean type checks
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    RejectOnValidationError: 'false',
                    EntitySlices: [{ TargetEntityName: 'Customers' }],
                })).ErrorMessage
            ).toMatch(/RejectOnValidationError.*boolean/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{ TargetEntityName: 'Customers', SliceID: 's'.repeat(201) }],
                })).ErrorMessage
            ).toMatch(/SliceID.*200/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        FieldMappings: [{ SourceColumn: '', DestinationField: 'Status', TransformPipelineJson: '[]' }],
                    }],
                })).ErrorMessage
            ).toMatch(/DefaultValue|TransformPipelineJson/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        FieldMappings: [{
                            SourceColumn: 'Name',
                            DestinationField: 'Name',
                            TransformPipelineJson: JSON.stringify(Array.from({ length: 21 }, () => ({ Type: 'trim', Config: {} }))),
                        }],
                    }],
                })).ErrorMessage
            ).toMatch(/exceeding the maximum of 20/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        FieldMappings: [{ SourceColumn: 'A', DestinationField: 'B', DefaultValue: 123 }],
                    }],
                })).ErrorMessage
            ).toMatch(/DefaultValue.*string/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        RowExpansion: { QuantityColumn: 'Qty', SplitAmountColumns: 'Amount' },
                    }],
                })).ErrorMessage
            ).toMatch(/SplitAmountColumns.*array/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        RowExpansion: { QuantityColumn: 'Qty', SplitAmountColumns: ['Amount', ''] },
                    }],
                })).ErrorMessage
            ).toMatch(/SplitAmountColumns.*non-empty strings/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        RowExpansion: { QuantityColumn: 'Qty', SequenceFieldName: 42 },
                    }],
                })).ErrorMessage
            ).toMatch(/SequenceFieldName.*string/i);
            expect(
                ParseMappingSpecJsonParam(JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [{
                        TargetEntityName: 'Customers',
                        RowExpansion: { QuantityColumn: 'Qty', ExternalIdSuffixFormat: 42 },
                    }],
                })).ErrorMessage
            ).toMatch(/ExternalIdSuffixFormat.*string/i);

            // 3. AssertRetryRunBelongsToIntegration rejects null ConfigData and RunSync ConfigData without RunType
            const makeRunMd = (configData: string | null) =>
                ({
                    Entities: [],
                    GetEntityObject: vi.fn(async () => ({
                        CompanyIntegrationID: VALID_COMPANY_INTEGRATION_ID,
                        Status: 'Failed',
                        ConfigData: configData,
                        Load: vi.fn(async () => true),
                    })),
                }) as unknown as IMetadataProvider;
            await expect(
                AssertRetryRunBelongsToIntegration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VALID_COMPANY_INTEGRATION_ID, makeTestUser(), makeRunMd(null))
            ).rejects.toThrow(/missing ConfigData/i);
            await expect(
                AssertRetryRunBelongsToIntegration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', VALID_COMPANY_INTEGRATION_ID, makeTestUser(), makeRunMd(JSON.stringify({ triggerType: 'Manual', options: null })))
            ).rejects.toThrow(/not a direct flat-file import run/i);

            // 4. Case-insensitive ZIP/DEFLATE/SpreadsheetEngine error classification -> INVALID_PARAMETER
            for (const msg of [
                'Invalid ZIP archive: End of Central Directory signature not found.',
                'Invalid or truncated ZIP archive.',
                'ZIP CRC-32 mismatch for xl/sheet1.xml',
                'Truncated DEFLATE stream',
                'Spreadsheet import rejected: exceeds cell cap',
                'File requires ContentBytes to parse XLSX format.',
            ]) {
                expect(
                    ClassifyFlatFileActionError(new Error(msg), 'Test').ResultCode,
                    `Expected INVALID_PARAMETER for: ${msg}`
                ).toBe('INVALID_PARAMETER');
            }

            // 5. Google Sheet MIME with parameters & conflicting Format:'csv' rejected; .xlsx StoragePath sets Format:'xlsx'
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'Drive', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: true },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async () => ({
                    size: 0,
                    isDirectory: false,
                    contentType: 'application/vnd.google-apps.spreadsheet; charset=utf-8',
                })),
                GetObject: vi.fn(async () => Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'Q1 Budget', Format: 'csv', StoragePath: 'Finance/Q1 Budget', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/cannot be parsed with explicit Format/i);

            const corruptXlsxResolved = await ResolveStoredFlatFileInputs(
                [{ FileName: 'report_no_ext', StoragePath: 'Finance/corrupt.xlsx', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                makeTestUser(),
                async () => ({ ContentBytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]) })
            );
            expect(corruptXlsxResolved[0].Format).toBe('xlsx');
        });

        it('covers Pass 10 hardening: full ZIP/DEFLATE/SpreadsheetEngine error classification, non-string FilesJSON/MappingSpecJSON rejection, whitespace-padded base64 ZIP magic detection, and trimmed blank Name fallback', () => {
            // 1. Additional SpreadsheetEngine / ZIP / DEFLATE user-input errors -> INVALID_PARAMETER, while worker isolation stays UNEXPECTED_ERROR
            for (const msg of [
                'Spreadsheet rejected: worksheet XML exceeds limit',
                'Invalid or truncated local ZIP header for xl/workbook.xml',
                'Truncated compressed payload for ZIP entry xl/sheet1.xml',
                'ZIP entry size mismatch for xl/sharedStrings.xml',
                'Oversubscribed Huffman tree in DEFLATE stream',
                'Corrupt stored DEFLATE block length mismatch',
            ]) {
                expect(
                    ClassifyFlatFileActionError(new Error(msg), 'Test').ResultCode,
                    `Expected INVALID_PARAMETER for: ${msg}`
                ).toBe('INVALID_PARAMETER');
            }
            expect(
                ClassifyFlatFileActionError(new Error('Spreadsheet operation timed out and was rejected: worker pool busy'), 'Test').ResultCode
            ).toBe('UNEXPECTED_ERROR');

            // 2. Non-string ContentText / ContentBase64 / StoragePath rejected even when another source is supplied
            expect(
                ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentText: 123, StoragePath: 'imports/a.csv' }])).ErrorMessage
            ).toMatch(/ContentText.*string/i);
            expect(
                ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', ContentBase64: { raw: 1 }, ContentText: 'a\n1\n' }])).ErrorMessage
            ).toMatch(/ContentBase64.*string/i);
            expect(
                ParseFilesJsonParam(JSON.stringify([{ FileName: 'a.csv', StoragePath: 42, ContentText: 'a\n1\n' }])).ErrorMessage
            ).toMatch(/StoragePath.*string/i);

            // 3. Base64 ZIP magic detection works even after 80+ leading whitespace characters
            const paddedZipBase64 = `${' \n\t'.repeat(30)}${Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]).toString('base64')}`;
            const parsedPaddedZip = ParseFilesJsonParam(
                JSON.stringify([{ FileName: 'upload_no_ext', ContentBase64: paddedZipBase64 }])
            );
            expect(parsedPaddedZip.ErrorMessage).toBeUndefined();
            expect(parsedPaddedZip.Files?.[0]?.Format).toBe('xlsx');

            // 4. MappingSpecJSON trims blank Name -> 'Flat File Import' and rejects non-string LayoutFingerprintHash / slice identifiers
            const blankNameParsed = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    Name: '   ',
                    EntitySlices: [{ TargetEntityName: 'Customers' }],
                })
            );
            expect(blankNameParsed.ErrorMessage).toBeUndefined();
            expect(blankNameParsed.MappingSpec?.Name).toBe('Flat File Import');

            expect(
                ParseMappingSpecJsonParam(
                    JSON.stringify({
                        Version: '1.0',
                        LayoutFingerprintHash: 999,
                        EntitySlices: [{ TargetEntityName: 'Customers' }],
                    })
                ).ErrorMessage
            ).toMatch(/LayoutFingerprintHash.*string/i);

            for (const field of ['SliceID', 'SourceFileName', 'SourceSheetName', 'TargetEntityID'] as const) {
                const res = ParseMappingSpecJsonParam(
                    JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{ TargetEntityName: 'Customers', [field]: 12345 }],
                    })
                );
                expect(res.ErrorMessage, `Expected rejection for non-string ${field}`).toMatch(new RegExp(`${field}.*string`, 'i'));
            }
        });

        it('covers Pass 11 fixes: sampled .xlsx CSV preview payload, trimmed MappingSpec fields & non-blank ExternalKeyColumns, streaming/non-streaming abort classification, and non-streaming HEAD error surfacing', async () => {
            // 1. Sampled .xlsx sheet serialized as Format:'csv' + ContentText MUST succeed (fixes Step 2 AI preview for >12KB .xlsx)
            const sampledXlsxPreview = ParseFilesJsonParam(
                JSON.stringify([
                    {
                        FileName: 'large_workbook.xlsx',
                        SheetName: 'Orders',
                        Format: 'csv',
                        ContentText: 'OrderCode,Amount\nO1,99.50\n',
                    },
                ])
            );
            expect(sampledXlsxPreview.ErrorMessage).toBeUndefined();
            expect(sampledXlsxPreview.Files?.[0]?.Format).toBe('csv');
            expect(sampledXlsxPreview.Files?.[0]?.ContentText).toContain('OrderCode');

            // Unspecified Format on .xlsx with ContentText is still rejected
            expect(
                ParseFilesJsonParam(
                    JSON.stringify([{ FileName: 'large_workbook.xlsx', ContentText: 'OrderCode,Amount\nO1,99.50\n' }])
                ).ErrorMessage
            ).toMatch(/XLSX workbook.*ContentBase64/i);

            // 2. Rejects blank ExternalKeyColumns and trims DestinationField / ReferenceMappings / SequenceFieldName
            expect(
                ParseMappingSpecJsonParam(
                    JSON.stringify({
                        Version: '1.0',
                        EntitySlices: [{ TargetEntityName: 'Customers', ExternalKeyColumns: ['   '] }],
                    })
                ).ErrorMessage
            ).toMatch(/ExternalKeyColumns.*non-empty/i);

            const trimmedSpec = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    EntitySlices: [
                        {
                            TargetEntityName: ' Orders ',
                            ExternalKeyColumns: ['OrderNum'],
                            FieldMappings: [{ SourceColumn: 'Total', DestinationField: ' TotalAmount ' }],
                            ReferenceMappings: [
                                {
                                    DestinationField: ' CustomerID ',
                                    ParentEntityName: ' Customers ',
                                    SourceParentKeyColumn: ' CustEmail ',
                                    IsRequired: true,
                                },
                            ],
                            RowExpansion: {
                                QuantityColumn: 'Qty',
                                SequenceFieldName: '   ',
                            },
                        },
                    ],
                })
            );
            expect(trimmedSpec.ErrorMessage).toBeUndefined();
            const s0 = trimmedSpec.MappingSpec!.EntitySlices[0];
            expect(s0.FieldMappings[0].DestinationField).toBe('TotalAmount');
            expect(s0.ReferenceMappings?.[0]).toEqual({
                DestinationField: 'CustomerID',
                ParentEntityName: 'Customers',
                SourceParentKeyColumn: 'CustEmail',
                IsRequired: true,
            });
            expect(s0.RowExpansion?.SequenceFieldName).toBeUndefined();

            // 3. Streaming download abort whose destroyed stream rejects classifies as CANCELLED
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'S3', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: true },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable').mockResolvedValue(undefined);

            const abortCtrl1 = new AbortController();
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async () => ({ size: 100, isDirectory: false })),
                GetObjectStream: vi.fn(async () => ({
                    Stream: {
                        destroy: vi.fn(),
                        async *[Symbol.asyncIterator]() {
                            abortCtrl1.abort();
                            throw new Error('Premature close');
                        },
                    },
                })),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            let streamErr: unknown;
            try {
                await ResolveStoredFlatFileInputs(
                    [{ FileName: 'big.csv', StoragePath: 'imports/big.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    undefined,
                    { AbortSignal: abortCtrl1.signal }
                );
            } catch (err) {
                streamErr = err;
            }
            const streamClassified = ClassifyFlatFileActionError(streamErr, 'Test');
            expect(streamClassified.ResultCode).toBe('UNEXPECTED_ERROR');
            expect(streamClassified.Message).toBe('The flat file import operation was cancelled.');

            // 4. Non-streaming GetObject abort classifies as cancelled; HEAD metadata error surfaces instead of being masked
            const abortCtrl2 = new AbortController();
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: false,
                GetObjectMetadata: vi.fn(async () => ({ size: 50, isDirectory: false })),
                GetObject: vi.fn(async () => {
                    abortCtrl2.abort();
                    return Buffer.from('a,b\n1,2\n');
                }),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            let nonStreamAbortErr: unknown;
            try {
                await ResolveStoredFlatFileInputs(
                    [{ FileName: 'small.csv', StoragePath: 'imports/small.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    undefined,
                    { AbortSignal: abortCtrl2.signal }
                );
            } catch (err) {
                nonStreamAbortErr = err;
            }
            const nonStreamClassified = ClassifyFlatFileActionError(nonStreamAbortErr, 'Test');
            expect(nonStreamClassified.ResultCode).toBe('UNEXPECTED_ERROR');
            expect(nonStreamClassified.Message).toBe('The flat file import operation was cancelled.');

            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: false,
                GetObjectMetadata: vi.fn(async () => {
                    throw new Error('StorageRootNotConfiguredError: missing root dir');
                }),
                GetObject: vi.fn(async () => Buffer.from('')),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            let headErr: unknown;
            try {
                await ResolveStoredFlatFileInputs(
                    [{ FileName: 'small.csv', StoragePath: 'imports/small.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                );
            } catch (err) {
                headErr = err;
            }
            expect(headErr instanceof Error ? headErr.message : '').toContain('StorageRootNotConfiguredError');
            expect(ClassifyFlatFileActionError(headErr, 'Test').ResultCode).toBe('UNEXPECTED_ERROR');
        });

        it('covers Pass 12 fixes: trims MappingSpec fields, rejects ZIP/XLSX payloads with explicit csv/tsv Format (inline & stored), rejects negative metadata.size, and classifies cancelled driver throws', async () => {
            // 1. ParseMappingSpecJsonParam trims LayoutFingerprintHash, SourceFileName, ExternalKeyColumns, SourceColumn, SplitAmountColumns
            const parsedSpec = ParseMappingSpecJsonParam(
                JSON.stringify({
                    Version: '1.0',
                    LayoutFingerprintHash: '  fp-trimmed  ',
                    EntitySlices: [
                        {
                            TargetEntityName: 'Orders',
                            SourceFileName: '  orders.csv  ',
                            ExternalKeyColumns: ['  OrderNum  ', '  LineNum  '],
                            FieldMappings: [
                                { SourceColumn: '  Total  ', DestinationField: 'TotalAmount' },
                            ],
                            RowExpansion: {
                                QuantityColumn: 'Qty',
                                SplitAmountColumns: ['  Total  ', '  Tax  '],
                            },
                        },
                    ],
                })
            );
            expect(parsedSpec.ErrorMessage).toBeUndefined();
            expect(parsedSpec.MappingSpec?.LayoutFingerprintHash).toBe('fp-trimmed');
            const slice = parsedSpec.MappingSpec!.EntitySlices[0];
            expect(slice.SourceFileName).toBe('orders.csv');
            expect(slice.ExternalKeyColumns).toEqual(['OrderNum', 'LineNum']);
            expect(slice.FieldMappings[0].SourceColumn).toBe('Total');
            expect(slice.RowExpansion?.SplitAmountColumns).toEqual(['Total', 'Tax']);

            // 2. Inline base64 ZIP magic with explicit Format: 'csv' or 'tsv' is rejected
            const zipB64 = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]).toString('base64');
            expect(
                ParseFilesJsonParam(
                    JSON.stringify([{ FileName: 'data.csv', Format: 'csv', ContentBase64: zipB64 }])
                ).ErrorMessage
            ).toMatch(/binary ZIP\/XLSX.*Format 'csv'/i);
            expect(
                ParseFilesJsonParam(
                    JSON.stringify([{ FileName: 'data.tsv', Format: 'tsv', ContentBase64: zipB64 }])
                ).ErrorMessage
            ).toMatch(/binary ZIP\/XLSX.*Format 'tsv'/i);

            // 3. Stored file: XLSX MIME with Format:'csv' rejected before download; streaming ZIP magic aborts on first chunk
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount').mockReturnValue({
                account: { ID: VALID_STORAGE_ACCOUNT_ID, Name: 'S3', ProviderID: VALID_STORAGE_PROVIDER_ID },
                provider: { ID: VALID_STORAGE_PROVIDER_ID, IsActive: true },
            } as unknown as ReturnType<typeof FileStorageEngine.Instance.ResolveStorageAccount>);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertAccountAccess').mockResolvedValue(undefined);
            vi.spyOn(StorageAccessEvaluator.Instance, 'AssertTrackedObjectsReadable').mockResolvedValue(undefined);

            const streamSpyMime = vi.fn();
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async () => ({
                    size: 120,
                    isDirectory: false,
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                })),
                GetObjectStream: streamSpyMime,
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'sheet.csv', Format: 'csv', StoragePath: 'imports/sheet.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/XLSX content type.*Format 'csv'/i);
            expect(streamSpyMime).not.toHaveBeenCalled();

            let chunksRead = 0;
            const destroySpy = vi.fn();
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: true,
                GetObjectMetadata: vi.fn(async () => ({ size: 10_000, isDirectory: false, contentType: 'application/octet-stream' })),
                GetObjectStream: vi.fn(async () => ({
                    Stream: {
                        destroy: destroySpy,
                        async *[Symbol.asyncIterator]() {
                            chunksRead++;
                            yield new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
                            chunksRead++;
                            yield new Uint8Array(4096);
                        },
                    },
                })),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'disguised.csv', Format: 'csv', StoragePath: 'imports/disguised.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/binary ZIP\/XLSX.*Format 'csv'/i);
            expect(chunksRead).toBe(1);
            expect(destroySpy).toHaveBeenCalled();

            // 4. Negative metadata.size is treated as unknown (rejected on non-streaming driver)
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: false,
                GetObjectMetadata: vi.fn(async () => ({ size: -1, isDirectory: false })),
                GetObject: vi.fn(async () => Buffer.from('a,b\n1,2\n')),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'neg.csv', StoragePath: 'imports/neg.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser()
                )
            ).rejects.toThrow(/Unable to verify file size/i);

            // 5. Driver throw while AbortSignal is aborted classifies as cancellation on GetObject & GetObjectStream
            const abortCtrl3 = new AbortController();
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                SupportsStreaming: false,
                GetObjectMetadata: vi.fn(async () => ({ size: 100, isDirectory: false })),
                GetObject: vi.fn(async () => {
                    abortCtrl3.abort();
                    throw new Error('ECONNRESET');
                }),
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            let abortThrowErr: unknown;
            try {
                await ResolveStoredFlatFileInputs(
                    [{ FileName: 'a.csv', StoragePath: 'imports/a.csv', StorageAccountID: VALID_STORAGE_ACCOUNT_ID }],
                    makeTestUser(),
                    undefined,
                    { AbortSignal: abortCtrl3.signal }
                );
            } catch (err) {
                abortThrowErr = err;
            }
            const classifiedAbort = ClassifyFlatFileActionError(abortThrowErr, 'Test');
            expect(classifiedAbort.ResultCode).toBe('UNEXPECTED_ERROR');
            expect(classifiedAbort.Message).toBe('The flat file import operation was cancelled.');
        });
    });
});

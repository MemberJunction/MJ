import { describe, it, expect, vi, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    FlatFileImportOrchestrator,
    type FlatFileImportRequest,
    type FlatFileImportResult,
    type FlatFilePreviewResult,
} from '@memberjunction/integration-engine';
import {
    CreateMJFileStorageContentLoader,
    CreateMJFlatFileAiSuggestionProvider,
    FLAT_FILE_COLUMN_MAPPING_PROMPT_NAME,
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
                    RetryOfRunID: 'run-prev-9',
                    SaveLayoutForReuse: 'true',
                })
            );

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PREFLIGHT_VALIDATION_FAILED');
            expect(getOutputParam(result.Params, 'RejectedByPreflight')?.Value).toBe(true);
            expect(getOutputParam(result.Params, 'RecordsCreated')?.Value).toBe(0);

            const calledRequest: FlatFileImportRequest = executeSpy.mock.calls[0][0];
            expect(calledRequest.RetryOfRunID).toBe('run-prev-9');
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
                            StorageAccountID: 'ACC-1',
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
                    StorageAccountID: 'ACC-1',
                }),
                expect.anything()
            );
            expect(writeSpy).not.toHaveBeenCalled();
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
                result: { Suggestions: [{ SourceColumn: 'col_a', DestinationEntityName: 'Customers', DestinationFieldName: 'CustomerCode' }] },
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
            expect(passedParams.data).toHaveProperty('SourceSheetsJson');
            expect(passedParams.data).toHaveProperty('TargetEntitiesJson');
            expect(passedParams.data).toHaveProperty('ExpectedJsonSchema');
            expect(JSON.parse(output)).toMatchObject({
                Suggestions: [{ SourceColumn: 'col_a', DestinationEntityName: 'Customers', DestinationFieldName: 'CustomerCode' }],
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

        it('loads CSV text and XLSX bytes through FileStorageEngine and rejects path traversal', async () => {
            vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(FileStorageEngine.Instance, 'GetAccountById').mockReturnValue({
                ID: 'ACC-1111',
                Name: 'Primary Storage',
            } as ReturnType<typeof FileStorageEngine.Instance.GetAccountById>);
            const getObjectSpy = vi.fn(async ({ fullPath }: { fullPath: string }) =>
                fullPath.endsWith('.xlsx')
                    ? Buffer.from([0x50, 0x4b, 0x03, 0x04])
                    : Buffer.from('A,B\n1,2\n', 'utf8')
            );
            vi.spyOn(FileStorageEngine.Instance, 'GetDriver').mockResolvedValue({
                GetObject: getObjectSpy,
            } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.GetDriver>>);

            const loader = CreateMJFileStorageContentLoader();
            const resolved = await ResolveStoredFlatFileInputs(
                [
                    { FileName: 'data.csv', StoragePath: 'imports/data.csv', StorageAccountID: 'ACC-1111' },
                    { FileName: 'book.xlsx', StoragePath: 'imports/book.xlsx', StorageAccountID: 'ACC-1111' },
                ],
                makeTestUser(),
                loader
            );

            expect(resolved[0].ContentText).toBe('A,B\n1,2\n');
            expect(resolved[1].ContentBytes).toBeInstanceOf(Uint8Array);
            expect(Array.from(resolved[1].ContentBytes ?? [])).toEqual([0x50, 0x4b, 0x03, 0x04]);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'bad.csv', StoragePath: '../etc/passwd', StorageAccountID: 'ACC-1111' }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'enc.csv', StoragePath: '%2e%2e/etc/passwd', StorageAccountID: 'ACC-1111' }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'dbl.csv', StoragePath: '%252e%252e/etc/passwd', StorageAccountID: 'ACC-1111' }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/path traversal/i);

            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'abs.csv', StoragePath: '/etc/passwd', StorageAccountID: 'ACC-1111' }],
                    makeTestUser(),
                    loader
                )
            ).rejects.toThrow(/absolute path/i);

            const tinyLoader = CreateMJFileStorageContentLoader({ MaxFileBytes: 4 });
            await expect(
                ResolveStoredFlatFileInputs(
                    [{ FileName: 'big.csv', StoragePath: 'imports/big.csv', StorageAccountID: 'ACC-1111' }],
                    makeTestUser(),
                    tinyLoader
                )
            ).rejects.toThrow(/exceeds the maximum allowed size/i);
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
    });
});

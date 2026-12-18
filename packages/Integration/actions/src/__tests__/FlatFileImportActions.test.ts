import { describe, it, expect, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { BaseAction } from '@memberjunction/actions';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    FlatFileImportOrchestrator,
    type FlatFileImportRequest,
    type FlatFileImportResult,
    type FlatFilePreviewResult,
} from '@memberjunction/integration-engine';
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

            expect(JSON.parse(String(sheetsOut?.Value))).toHaveLength(1);
            expect(JSON.parse(String(suggestionsOut?.Value)).Suggestions).toHaveLength(1);
            expect(JSON.parse(String(dryRunOut?.Value)).IsValid).toBe(true);
            expect(isValidOut?.Value).toBe(true);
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

            const missingFiles = await action.Run(
                makeActionParams({ CompanyIntegrationID: 'ci-1', MappingSpecJSON: VALID_MAPPING_SPEC_JSON })
            );
            expect(missingFiles.Success).toBe(false);
            expect(missingFiles.ResultCode).toBe('MISSING_PARAMETER');
            expect(missingFiles.Message).toContain('FilesJSON');

            const missingSpec = await action.Run(
                makeActionParams({ CompanyIntegrationID: 'ci-1', FilesJSON: VALID_FILES_JSON })
            );
            expect(missingSpec.Success).toBe(false);
            expect(missingSpec.ResultCode).toBe('MISSING_PARAMETER');
            expect(missingSpec.Message).toContain('MappingSpecJSON');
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
                    CompanyIntegrationID: 'ci-1',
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
                    CompanyIntegrationID: 'ci-1',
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
    });
});

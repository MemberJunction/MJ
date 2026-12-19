import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseDocumentParser, ParsePageParams, ParsePageResult } from '@memberjunction/ai';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { CredentialEngine } from '@memberjunction/credentials';
import type { UserInfo } from '@memberjunction/core';
import { AIDocumentParserRunner, DOCUMENT_PARSER_MODEL_TYPE } from '../document/AIDocumentParserRunner';
import { DocumentLayoutService } from '../document/DocumentLayoutService';

const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let nextPrimaryError: Error | null = null;
let primaryCalls = 0;
let fallbackCalls = 0;

@RegisterClass(BaseDocumentParser, 'TestPrimaryDocumentParser')
class TestPrimaryDocumentParser extends BaseDocumentParser {
    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        primaryCalls++;
        if (nextPrimaryError) {
            throw nextPrimaryError;
        }
        return {
            PageNumber: params.PageNumber,
            Elements: [{ Class: 'Title', VendorClass: 'Title', Text: '# Primary Title' }],
            Markdown: '# Primary Title',
        };
    }
}

@RegisterClass(BaseDocumentParser, 'TestFallbackDocumentParser')
class TestFallbackDocumentParser extends BaseDocumentParser {
    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        fallbackCalls++;
        return {
            PageNumber: params.PageNumber,
            Elements: [{ Class: 'Text', VendorClass: 'Text', Text: 'Fallback body' }],
            Markdown: 'Fallback body',
        };
    }
}

@RegisterClass(BaseDocumentParser, 'TestOptInLocalDocumentParser')
class TestOptInLocalDocumentParser extends BaseDocumentParser {
    public static override readonly RequiresAPIKey = false;
    public static readonly RequiresExplicitVendorOptIn = true;

    public override get SupportsBoundingBoxes(): boolean {
        return false;
    }

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        return {
            PageNumber: params.PageNumber,
            Elements: [{ Class: 'Text', VendorClass: 'Text', Text: 'Local markdown' }],
            Markdown: 'Local markdown',
        };
    }
}

function makeModel(id: string, name: string, powerRank: number, apiName?: string) {
    return {
        ID: id,
        Name: name,
        IsActive: true,
        AIModelType: DOCUMENT_PARSER_MODEL_TYPE,
        AIModelTypeID: 'TYPE-DOC-PARSER',
        PowerRank: powerRank,
        APIName: apiName ?? null,
    };
}

function makeModelVendor(id: string, modelId: string, vendorId: string, vendorName: string, driverClass: string, priority: number, apiName: string) {
    return {
        ID: id,
        ModelID: modelId,
        VendorID: vendorId,
        Vendor: vendorName,
        DriverClass: driverClass,
        Priority: priority,
        Status: 'Active',
        Type: 'Inference Provider',
        TypeID: 'VTD-INFERENCE',
        APIName: apiName,
    };
}

const FAKE_USER = { ID: 'USER-1', Name: 'Test User', Email: 'test@example.com' } as unknown as UserInfo;

describe('AIDocumentParserRunner', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        nextPrimaryError = null;
        primaryCalls = 0;
        fallbackCalls = 0;

        // Ensure classes remain referenced so @RegisterClass runs
        expect(TestPrimaryDocumentParser).toBeDefined();
        expect(TestFallbackDocumentParser).toBeDefined();
        expect(TestOptInLocalDocumentParser).toBeDefined();
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseDocumentParser, 'TestPrimaryDocumentParser')).toBeDefined();

        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'HasCredentialBindings').mockReturnValue(false);
        vi.spyOn(AIEngine.Instance, 'IsInferenceProvider').mockImplementation((mv) => mv.Type === 'Inference Provider');
        vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(CredentialEngine.Instance, 'GetDefaultCredentialForType').mockReturnValue(undefined);
        const mv1 = makeModelVendor('MV-1', 'M-1', 'V-PRIMARY', 'NVIDIA', 'TestPrimaryDocumentParser', 1, 'nvidia/nemotron-3.5-parse');
        const mv2 = makeModelVendor('MV-2', 'M-1', 'V-FALLBACK', 'Self-Hosted OpenAI-Compatible', 'TestFallbackDocumentParser', 2, 'nvidia/Nemotron-3.5-Parse');
        const mv3 = makeModelVendor('MV-3', 'M-2', 'V-LOCAL', 'Ollama', 'TestOptInLocalDocumentParser', 10, 'glm-ocr');
        vi.spyOn(AIEngine.Instance, 'ModelVendors', 'get').mockReturnValue([mv1, mv2, mv3] as never);
        vi.spyOn(AIEngine.Instance, 'ModelTypesByID', 'get').mockReturnValue(
            new Map([['type-doc-parser', { ID: 'TYPE-DOC-PARSER', Name: DOCUMENT_PARSER_MODEL_TYPE } as never]]),
        );
        vi.spyOn(AIEngine.Instance, 'VendorsByID', 'get').mockReturnValue(
            new Map([
                ['v-primary', { ID: 'V-PRIMARY', Name: 'NVIDIA' } as never],
                ['v-fallback', { ID: 'V-FALLBACK', Name: 'Self-Hosted OpenAI-Compatible' } as never],
                ['v-local', { ID: 'V-LOCAL', Name: 'Ollama' } as never],
            ]),
        );
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            makeModel('M-1', 'Nemotron 3.5 Parse', 80),
            makeModel('M-2', 'GLM-OCR (Ollama)', 50),
        ] as never);
        vi.spyOn(AIEngine.Instance, 'ModelVendorsByModelID', 'get').mockReturnValue(
            new Map([
                ['m-1', [mv1, mv2] as never],
                ['m-2', [mv3] as never],
            ]),
        );
    });

    afterEach(() => {
        delete process.env['AI_VENDOR_API_KEY__TestPrimaryDocumentParser'];
        delete process.env['AI_VENDOR_API_KEY__TestFallbackDocumentParser'];
    });

    it('should return NO_PARSER_CONFIGURED when no document parser has credentials and local opt-in is not requested', async () => {
        const runner = new AIDocumentParserRunner();
        const result = await runner.ParsePage({
            ContextUser: FAKE_USER,
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });

        expect(result.Success).toBe(false);
        expect(result.ErrorCode).toBe('NO_PARSER_CONFIGURED');
    });

    it('should select the highest-priority credentialed driver and fail over on retriable error', async () => {
        const runner = new AIDocumentParserRunner();
        nextPrimaryError = Object.assign(new Error('503 Service Unavailable'), { status: 503 });

        const result = await runner.ParsePage({
            ContextUser: FAKE_USER,
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 2,
            APIKeys: [
                { driverClass: 'TestPrimaryDocumentParser', apiKey: 'key-1' },
                { driverClass: 'TestFallbackDocumentParser', apiKey: 'key-2' },
            ],
        });

        expect(result.Success).toBe(true);
        expect(primaryCalls).toBe(1);
        expect(fallbackCalls).toBe(1);
        expect(result.DriverClass).toBe('TestFallbackDocumentParser');
        expect(result.Result?.PageNumber).toBe(2);
        expect(result.Result?.Markdown).toBe('Fallback body');
    });

    it('should allow explicit ModelName selection of a keyless local opt-in driver', async () => {
        const runner = new AIDocumentParserRunner();
        const result = await runner.ParsePage({
            ContextUser: FAKE_USER,
            ModelName: 'GLM-OCR (Ollama)',
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });

        expect(result.Success).toBe(true);
        expect(result.DriverClass).toBe('TestOptInLocalDocumentParser');
        expect(result.ModelName).toBe('GLM-OCR (Ollama)');
        expect(result.Result?.Markdown).toBe('Local markdown');
    });

    it('should refuse pre-aborted signals with CANCELLED before calling any driver', async () => {
        const controller = new AbortController();
        controller.abort();
        const runner = new AIDocumentParserRunner();
        const result = await runner.ParsePage({
            ContextUser: FAKE_USER,
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
            Signal: controller.signal,
            APIKeys: [{ driverClass: 'TestPrimaryDocumentParser', apiKey: 'key-1' }],
        });

        expect(result.Success).toBe(false);
        expect(result.ErrorCode).toBe('CANCELLED');
        expect(primaryCalls).toBe(0);
    });

    it('should block keyless local fallback under RuntimeOnly without runtime APIKeys, and allow it when given runtime APIKeys', async () => {
        const runner = new AIDocumentParserRunner();

        // Without runtime keys, RuntimeOnly rejects keyless local driver (no host env fallthrough)
        const deniedRuntime = await runner.ResolveCandidates({
            ContextUser: FAKE_USER,
            ModelName: 'GLM-OCR (Ollama)',
            CredentialScope: 'RuntimeOnly',
        });
        expect(deniedRuntime).toHaveLength(0);

        // With a runtime API key (e.g. JSON endpoint credential), RuntimeOnly accepts the HTTP document parser driver
        const allowedRuntime = await runner.ResolveCandidates({
            ContextUser: FAKE_USER,
            ModelName: 'GLM-OCR (Ollama)',
            CredentialScope: 'RuntimeOnly',
            APIKeys: [{ driverClass: 'TestOptInLocalDocumentParser', apiKey: JSON.stringify({ endpoint: 'http://ollama.local:11434' }) }],
        });
        expect(allowedRuntime).toHaveLength(1);
        expect(allowedRuntime[0].DriverClass).toBe('TestOptInLocalDocumentParser');
    });

    it('should fail over when primary candidate exceeds TimeoutMS', async () => {
        const runner = new AIDocumentParserRunner();
        const slowDriver = new (class extends BaseDocumentParser {
            protected DoParse(params: ParsePageParams): Promise<ParsePageResult> {
                return new Promise((_resolve, reject) => {
                    params.Signal?.addEventListener('abort', () => reject(params.Signal?.reason ?? new Error('aborted')));
                });
            }
        })('key-1');
        const fastDriver = new TestFallbackDocumentParser('key-2');

        const result = await runner.ParsePage({
            ContextUser: FAKE_USER,
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
            TimeoutMS: 25,
            PreResolvedCandidates: [
                {
                    Driver: slowDriver,
                    ModelID: 'M-1',
                    ModelName: 'Slow Primary',
                    VendorName: 'NVIDIA',
                    DriverClass: 'SlowDriver',
                },
                {
                    Driver: fastDriver,
                    ModelID: 'M-1',
                    ModelName: 'Fast Fallback',
                    VendorName: 'Self-Hosted OpenAI-Compatible',
                    DriverClass: 'TestFallbackDocumentParser',
                },
            ],
        });

        expect(result.Success).toBe(true);
        expect(result.DriverClass).toBe('TestFallbackDocumentParser');
        expect(fallbackCalls).toBe(1);
    });
});

describe('DocumentLayoutService multi-page orchestration', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('should resolve candidates once per document, aggregate usage, and abort sibling workers on failure', async () => {
        const runner = new AIDocumentParserRunner();
        let page2Aborted = false;

        const multiPageDriver = new (class extends BaseDocumentParser {
            protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
                if (params.PageNumber === 1) {
                    throw new Error('page 1 upstream failure');
                }
                return new Promise((_resolve, reject) => {
                    params.Signal?.addEventListener('abort', () => {
                        page2Aborted = true;
                        reject(new Error('aborted sibling'));
                    });
                });
            }
        })('key-1');

        const resolveSpy = vi.spyOn(runner, 'ResolveCandidates').mockResolvedValue([
            {
                Driver: multiPageDriver,
                ModelID: 'M-1',
                ModelName: 'Nemotron 3.5 Parse',
                VendorName: 'NVIDIA',
                DriverClass: 'NvidiaNimDocumentParser',
            },
        ]);

        const service = new DocumentLayoutService(runner);
        // Stub preparePages to return 2 pages so concurrency=2 runs both simultaneously
        vi.spyOn(service as unknown as { preparePages: () => Promise<Array<{ PageNumber: number; Image: Uint8Array; MimeType: 'image/png' }>> }, 'preparePages').mockResolvedValue([
            { PageNumber: 1, Image: SAMPLE_PNG, MimeType: 'image/png' },
            { PageNumber: 2, Image: SAMPLE_PNG, MimeType: 'image/png' },
        ]);

        await expect(
            service.ParseDocument({
                Bytes: SAMPLE_PNG,
                FileType: 'png',
                ContextUser: FAKE_USER,
                Concurrency: 2,
            }),
        ).rejects.toThrow(/Failed to parse page 1/);

        expect(resolveSpy).toHaveBeenCalledTimes(1);
        expect(page2Aborted).toBe(true);
    });

    it('should aggregate Usage tokens across all pages deterministically', async () => {
        const driver = new (class extends BaseDocumentParser {
            protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
                return {
                    PageNumber: params.PageNumber,
                    Elements: [{ Class: 'Text', VendorClass: 'Text', Text: `Page ${params.PageNumber}` }],
                    Markdown: `Page ${params.PageNumber}`,
                    Usage: { InputTokens: 100, OutputTokens: 25, Milliseconds: 15 },
                };
            }
        })('key-1');

        const service = new DocumentLayoutService();
        vi.spyOn(service as unknown as { preparePages: () => Promise<Array<{ PageNumber: number; Image: Uint8Array; MimeType: 'image/png' }>> }, 'preparePages').mockResolvedValue([
            { PageNumber: 1, Image: SAMPLE_PNG, MimeType: 'image/png' },
            { PageNumber: 2, Image: SAMPLE_PNG, MimeType: 'image/png' },
        ]);

        const res = await service.ParseDocument({
            Bytes: SAMPLE_PNG,
            FileType: 'png',
            ParserOverride: { Driver: driver, ModelName: 'Test Model', VendorName: 'Test Vendor', DriverClass: 'TestDriver' },
        });

        expect(res.PageCount).toBe(2);
        expect(res.UsedModel).toBe('Test Model');
        expect(res.Usage).toEqual({ InputTokens: 200, OutputTokens: 50, Milliseconds: 30 });
    });
});

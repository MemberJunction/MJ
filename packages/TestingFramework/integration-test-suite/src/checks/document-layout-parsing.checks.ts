/**
 * document-layout-parsing.checks.ts — the 'document-layout-parsing' bundle (DLP1–DLP4, IT242):
 * deterministic, $0 server-transport integration checks verifying the full document layout parsing
 * stack against the live database, real AIEngine, real ActionEngineServer, real ClassFactory, and
 * real KnowledgeHubMetadataEngine:
 *
 * - DLP1 (read-only): Seeded `Document Parser` model type, vendors (`NVIDIA`, `Self-Hosted OpenAI-Compatible`,
 *   `Ollama`), models (`Nemotron 3.5 Parse`, `Nemotron Parse 2.0`, `GLM-OCR (Ollama)`), registered
 *   `BaseDocumentParser` / `BaseContentExtractor` drivers, and `Parse Document Layout` / `PDF Extractor`
 *   action metadata.
 * - DLP2 (read-only): `Parse Document Layout` action returns `NO_PARSER_CONFIGURED` on an image when no
 *   parser credentials/endpoints exist (proving local opt-in drivers do not probe localhost unconfigured),
 *   returns `MISSING_PARAMETER` / `UNSUPPORTED_FILE_TYPE` for bad inputs, and returns `SUCCESS` with
 *   `UsedTextLayer: true` (zero model calls) on a born-digital PDF in `Fallback` mode.
 * - DLP3 (mutating, self-cleaning): Seeds a throwaway `Document Parser` model backed by a deterministic
 *   `BaseDocumentParser` driver, executes `Parse Document Layout` on a PNG through real `ActionEngineServer`
 *   + `AIEngine` + `AIDocumentParserRunner`, and verifies `SUCCESS`, `UsedModel`, `Markdown`, normalized
 *   `Elements`, and `0..1` `BoundingBox` outputs.
 * - DLP4 (mutating, self-cleaning): Executes `DocumentLayoutExtractor` through `BaseContentExtractor.Resolve`
 *   on a PNG via the throwaway model, verifies `PageHeader`/`PageFooter` removal, section splitting at
 *   `Title`/`SectionHeader` with stable `p1-s1`/`p1-s2` keys, Markdown table preservation, and
 *   `DocumentLayout.regions` bounding boxes; also asserts `PDF` file type remains opt-in (`ExtractorKey='Pdf'`).
 */

import { RunView } from '@memberjunction/core';
import type { MJAIModelEntity, MJAIModelVendorEntity } from '@memberjunction/core-entities';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { BaseDocumentParser, ParsePageParams, ParsePageResult } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { ActionEngineServer } from '@memberjunction/actions';
import { BaseContentExtractor, ResolveTuning } from '@memberjunction/content-pipeline-base';
import { EscapeSQLString, MJGlobal, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
// Ensure server manifest registrations (including Nvidia, OpenAI, Ollama, ContentPipeline, CoreActions) are loaded
import '@memberjunction/server-bootstrap-lite';
import '@memberjunction/content-pipeline';
import '@memberjunction/core-actions';

const MOCK_DRIVER_CLASS = 'IT242MockDocumentParser';
const MOCK_MODEL_NAME = 'IT242 Mock Parser (mj-integration-test)';
const MOCK_MODEL_POWER_RANK = 10; // Low power rank so throwaway test model never outranks real models
const MOCK_VENDOR_PRIORITY = 99; // High numeric priority (lowest preference) unless explicitly targeted by ModelName

const SAMPLE_PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const SAMPLE_PNG_BASE64 = Buffer.from(SAMPLE_PNG_BYTES).toString('base64');

let mockDriverCallCount = 0;

@RegisterClass(BaseDocumentParser, MOCK_DRIVER_CLASS)
class IT242MockDocumentParser extends BaseDocumentParser {
    public static override readonly RequiresAPIKey = false;
    public static readonly RequiresExplicitVendorOptIn = true;

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        mockDriverCallCount++;
        return {
            PageNumber: params.PageNumber,
            Elements: [
                {
                    Class: 'PageHeader',
                    VendorClass: 'Page-header',
                    Text: 'IT242 Running Header',
                    BoundingBox: { X: 0.08, Y: 0.02, Width: 0.84, Height: 0.03 },
                },
                {
                    Class: 'Title',
                    VendorClass: 'Title',
                    Text: '# Scanned Policy Brief',
                    BoundingBox: { X: 0.1, Y: 0.1, Width: 0.75, Height: 0.05 },
                },
                {
                    Class: 'Text',
                    VendorClass: 'Text',
                    Text: 'Deterministic integration test content extracted from page image.',
                    BoundingBox: { X: 0.1, Y: 0.18, Width: 0.8, Height: 0.08 },
                },
                {
                    Class: 'SectionHeader',
                    VendorClass: 'Section-header',
                    Text: '## Budget Breakdown',
                    BoundingBox: { X: 0.1, Y: 0.3, Width: 0.45, Height: 0.04 },
                },
                {
                    Class: 'Table',
                    VendorClass: 'Table',
                    Text: '| Item | Cost |\n| --- | --- |\n| Hosting | $1,200 |',
                    BoundingBox: { X: 0.1, Y: 0.36, Width: 0.8, Height: 0.18 },
                },
                {
                    Class: 'PageFooter',
                    VendorClass: 'Page-footer',
                    Text: 'Page 1',
                    BoundingBox: { X: 0.45, Y: 0.94, Width: 0.1, Height: 0.03 },
                },
            ],
            Markdown: '',
            Usage: { InputTokens: 512, OutputTokens: 84, Milliseconds: 5 },
        };
    }
}

/** Builds a minimal valid 1-page born-digital PDF containing >50 characters of real embedded text. */
function buildTextPdfBase64(): string {
    const streamContent =
        'BT /F1 12 Tf 72 720 Td ' +
        '(MemberJunction Document Layout Parsing Integration Test Born Digital PDF Content Layer) Tj ET';
    const objects = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
        '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        `5 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    ];
    let body = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
        offsets.push(Buffer.byteLength(body, 'utf8'));
        body += obj;
    }
    const xrefOffset = Buffer.byteLength(body, 'utf8');
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
        body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(body, 'utf8').toString('base64');
}

/** Saves and clears document-parser env vars for the duration of `work`, always restoring them. */
async function withClearedParserEnv<T>(work: () => Promise<T>): Promise<T> {
    const keys = [
        'AI_VENDOR_API_KEY__NvidiaNimDocumentParser',
        'AI_VENDOR_API_KEY__OpenAICompatibleDocumentParser',
        'AI_VENDOR_API_KEY__OllamaDocumentParser',
        'NVIDIA_NIM_BASE_URL',
        'NVIDIA_API_KEY',
        'VLLM_BASE_URL',
        'OPENAI_COMPATIBLE_DOCUMENT_PARSER_BASE_URL',
        'OLLAMA_BASE_URL',
        'OLLAMA_HOST',
    ];
    const saved = new Map<string, string | undefined>();
    for (const key of keys) {
        saved.set(key, process.env[key]);
        delete process.env[key];
    }
    try {
        return await work();
    } finally {
        for (const [key, value] of saved) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    }
}

async function seedMockDocumentParserModel(ctx: IntegrationCheckContext): Promise<{
    ModelID: string;
    ModelVendorID: string;
    Cleanup: () => Promise<void>;
}> {
    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const docParserType = AIEngine.Instance.ModelTypes.find((t) => t.Name === 'Document Parser');
    Assert(Boolean(docParserType), 'Document Parser AIModelType must exist before seeding mock model');

    const ollamaVendor = AIEngine.Instance.Vendors.find((v) => v.Name === 'Ollama');
    Assert(Boolean(ollamaVendor), 'Ollama AIVendor must exist before seeding mock model');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const typeRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: AI Vendor Type Definitions',
            ExtraFilter: `Name = '${EscapeSQLString('Inference Provider')}'`,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(typeRes.Success && typeRes.Results.length > 0, 'Inference Provider vendor type definition must exist');
    const inferenceTypeId = typeRes.Results[0].ID;

    // Clean up any leftover fixture from an earlier interrupted run
    await deleteMockDocumentParserModel(ctx);

    const model = await ctx.Provider.GetEntityObject<MJAIModelEntity>('MJ: AI Models', ctx.User);
    model.NewRecord();
    model.Name = MOCK_MODEL_NAME;
    model.Description = 'Deterministic mock Document Parser model for IT242 (mj-integration-test — safe to delete)';
    model.AIModelTypeID = docParserType!.ID;
    model.PowerRank = MOCK_MODEL_POWER_RANK;
    model.IsActive = true;
    const modelSaved = await model.Save();
    Assert(modelSaved, `Failed to save IT242 mock model: ${model.LatestResult?.CompleteMessage ?? ''}`);

    const mv = await ctx.Provider.GetEntityObject<MJAIModelVendorEntity>('MJ: AI Model Vendors', ctx.User);
    mv.NewRecord();
    mv.ModelID = model.ID;
    mv.VendorID = ollamaVendor!.ID;
    mv.TypeID = inferenceTypeId;
    mv.Priority = MOCK_VENDOR_PRIORITY;
    mv.Status = 'Active';
    mv.DriverClass = MOCK_DRIVER_CLASS;
    mv.APIName = 'it242-mock-parser';
    mv.SupportedResponseFormats = 'Any';
    mv.SupportsEffortLevel = false;
    mv.SupportsStreaming = false;
    const mvSaved = await mv.Save();
    Assert(mvSaved, `Failed to save IT242 mock model vendor: ${mv.LatestResult?.CompleteMessage ?? ''}`);

    await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

    return {
        ModelID: model.ID,
        ModelVendorID: mv.ID,
        Cleanup: async () => {
            await deleteMockDocumentParserModel(ctx);
            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        },
    };
}

async function deleteMockDocumentParserModel(ctx: IntegrationCheckContext): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existing = await rv.RunView<MJAIModelEntity>(
        {
            EntityName: 'MJ: AI Models',
            ExtraFilter: `Name = '${EscapeSQLString(MOCK_MODEL_NAME)}'`,
            ResultType: 'entity_object',
        },
        ctx.User,
    );
    if (!existing.Success || existing.Results.length === 0) {
        return;
    }
    for (const model of existing.Results) {
        const mvs = await rv.RunView<MJAIModelVendorEntity>(
            {
                EntityName: 'MJ: AI Model Vendors',
                ExtraFilter: `ModelID = '${EscapeSQLString(model.ID)}'`,
                ResultType: 'entity_object',
            },
            ctx.User,
        );
        if (mvs.Success) {
            for (const mv of mvs.Results) {
                const deletedMv = await mv.Delete();
                Assert(deletedMv, `Failed to delete IT242 mock AIModelVendor ${mv.ID}: ${mv.LatestResult?.CompleteMessage ?? ''}`);
            }
        }
        const deletedModel = await model.Delete();
        Assert(deletedModel, `Failed to delete IT242 mock AIModel ${model.ID}: ${model.LatestResult?.CompleteMessage ?? ''}`);
    }
}

export const DocumentLayoutParsingChecks: NamedCheck[] = [
    {
        Id: 'document-layout-parsing.DLP1',
        Name: 'Seeded Document Parser metadata, drivers, and action definitions resolve cleanly',
        Fn: async (ctx: IntegrationCheckContext) => {
            Assert(Boolean(IT242MockDocumentParser), 'IT242MockDocumentParser class must be loaded');
            await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
            await ActionEngineServer.Instance.Config(false, ctx.User);

            const modelType = AIEngine.Instance.ModelTypes.find((t) => t.Name === 'Document Parser');
            Assert(Boolean(modelType), 'Expected AI Model Type "Document Parser" in metadata');

            for (const vendorName of ['NVIDIA', 'Self-Hosted OpenAI-Compatible', 'Ollama']) {
                const vendor = AIEngine.Instance.Vendors.find((v) => v.Name === vendorName);
                Assert(Boolean(vendor), `Expected AI Vendor "${vendorName}" in metadata`);
            }

            for (const modelName of ['Nemotron 3.5 Parse', 'Nemotron Parse 2.0', 'GLM-OCR (Ollama)']) {
                const model = AIEngine.Instance.Models.find((m) => m.Name === modelName);
                Assert(Boolean(model), `Expected AI Model "${modelName}" in metadata`);
                Assert(UUIDsEqual(model!.AIModelTypeID, modelType!.ID), `Model "${modelName}" must have type Document Parser`);
                const vendors = AIEngine.Instance.ModelVendorsByModelID.get(NormalizeUUID(model!.ID)) ?? [];
                Assert(vendors.length >= 2, `Model "${modelName}" should have Model Developer and Inference Provider rows`);
            }

            for (const driverClass of ['NvidiaNimDocumentParser', 'OpenAICompatibleDocumentParser', 'OllamaDocumentParser']) {
                const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDocumentParser, driverClass);
                Assert(Boolean(reg), `Expected BaseDocumentParser registration for "${driverClass}"`);
            }

            const extractor = BaseContentExtractor.Resolve('DocumentLayout');
            Assert(Boolean(extractor), 'Expected BaseContentExtractor registration for "DocumentLayout"');
            Assert(extractor!.Supports('pdf') && extractor!.Supports('png'), 'DocumentLayout must support pdf and png');

            const parseAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Parse Document Layout');
            Assert(Boolean(parseAction), 'Expected Action "Parse Document Layout" in metadata');
            AssertEqual(parseAction!.DriverClass, '__ParseDocumentLayout', 'Parse Document Layout DriverClass');

            const pdfAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'PDF Extractor');
            Assert(Boolean(pdfAction), 'Expected Action "PDF Extractor" in metadata');
            const fallbackParam = pdfAction!.Params.Items.find((p) => p.Name === 'FallbackToLayoutParser');
            Assert(Boolean(fallbackParam), 'Expected FallbackToLayoutParser param on PDF Extractor');
            AssertEqual(fallbackParam!.DefaultValue, 'false', 'FallbackToLayoutParser must default to false');
        },
    },
    {
        Id: 'document-layout-parsing.DLP2',
        Name: 'Parse Document Layout returns NO_PARSER_CONFIGURED when unconfigured, rejects bad inputs, and uses PDF text layer in Fallback mode',
        Fn: async (ctx: IntegrationCheckContext) => {
            await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
            await ActionEngineServer.Instance.Config(false, ctx.User);

            const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Parse Document Layout');
            Assert(Boolean(action), 'Parse Document Layout action must exist');

            await withClearedParserEnv(async () => {
                // 1. Missing input -> MISSING_PARAMETER
                const missing = await ActionEngineServer.Instance.RunAction({
                    Action: action!,
                    ContextUser: ctx.User,
                    Filters: [],
                    Params: [],
                });
                AssertEqual(missing.Success, false, 'Missing input must fail');
                AssertEqual(missing.Result?.ResultCode, 'MISSING_PARAMETER', 'Missing input result code');

                // 2. Unsupported file type -> UNSUPPORTED_FILE_TYPE
                const unsupported = await ActionEngineServer.Instance.RunAction({
                    Action: action!,
                    ContextUser: ctx.User,
                    Filters: [],
                    Params: [
                        { Name: 'Content', Type: 'Input', Value: Buffer.from('plain text').toString('base64') },
                        { Name: 'FileType', Type: 'Input', Value: 'docx' },
                    ],
                });
                AssertEqual(unsupported.Success, false, 'Unsupported file type must fail');
                AssertEqual(unsupported.Result?.ResultCode, 'UNSUPPORTED_FILE_TYPE', 'Unsupported file type result code');

                // 3. Image with no configured parser -> NO_PARSER_CONFIGURED
                const noParser = await ActionEngineServer.Instance.RunAction({
                    Action: action!,
                    ContextUser: ctx.User,
                    Filters: [],
                    Params: [
                        { Name: 'Content', Type: 'Input', Value: SAMPLE_PNG_BASE64 },
                        { Name: 'FileType', Type: 'Input', Value: 'png' },
                    ],
                });
                AssertEqual(noParser.Success, false, 'Unconfigured parser must fail');
                AssertEqual(noParser.Result?.ResultCode, 'NO_PARSER_CONFIGURED', 'Unconfigured parser result code');

                // 4. Born-digital PDF in Fallback mode -> SUCCESS with UsedTextLayer=true and zero model calls
                const pdfResult = await ActionEngineServer.Instance.RunAction({
                    Action: action!,
                    ContextUser: ctx.User,
                    Filters: [],
                    Params: [
                        { Name: 'Content', Type: 'Input', Value: buildTextPdfBase64() },
                        { Name: 'Mode', Type: 'Input', Value: 'Fallback' },
                    ],
                });
                AssertEqual(pdfResult.Success, true, `Born-digital PDF fallback should succeed: ${pdfResult.Message}`);
                AssertEqual(pdfResult.Result?.ResultCode, 'SUCCESS', 'Born-digital PDF result code');
                const usedTextLayer = pdfResult.Params?.find((p) => p.Name === 'UsedTextLayer' && p.Type === 'Output')?.Value;
                const markdown = String(pdfResult.Params?.find((p) => p.Name === 'Markdown' && p.Type === 'Output')?.Value ?? '');
                AssertEqual(usedTextLayer, true, 'Born-digital PDF must use embedded text layer');
                Assert(markdown.includes('Born Digital PDF Content Layer'), `Expected embedded PDF text, got: ${markdown}`);
            });
        },
    },
    {
        Id: 'document-layout-parsing.DLP3',
        Name: 'Parse Document Layout succeeds end-to-end against a seeded Document Parser model through AIEngine and ActionEngineServer',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext) => {
            mockDriverCallCount = 0;
            const seeded = await seedMockDocumentParserModel(ctx);
            try {
                await ActionEngineServer.Instance.Config(false, ctx.User);
                const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Parse Document Layout');
                Assert(Boolean(action), 'Parse Document Layout action must exist');

                const res = await ActionEngineServer.Instance.RunAction({
                    Action: action!,
                    ContextUser: ctx.User,
                    Filters: [],
                    Params: [
                        { Name: 'Content', Type: 'Input', Value: SAMPLE_PNG_BASE64 },
                        { Name: 'ModelName', Type: 'Input', Value: MOCK_MODEL_NAME },
                        { Name: 'IncludeBoundingBoxes', Type: 'Input', Value: 'true' },
                    ],
                });

                AssertEqual(res.Success, true, `Parse Document Layout should succeed: ${res.Message}`);
                AssertEqual(res.Result?.ResultCode, 'SUCCESS', 'ResultCode should be SUCCESS');
                AssertEqual(mockDriverCallCount, 1, 'Mock parser should be called once');

                const output = (name: string) => res.Params?.find((p) => p.Name === name && p.Type === 'Output')?.Value;
                AssertEqual(output('UsedModel'), MOCK_MODEL_NAME, 'UsedModel output');
                AssertEqual(output('UsedTextLayer'), false, 'UsedTextLayer output');
                AssertEqual(output('PageCount'), 1, 'PageCount output');
                Assert(String(output('Markdown')).includes('# Scanned Policy Brief'), 'Markdown should contain title');
                const elements = output('Elements') as Array<{ Class: string; BoundingBox?: { X: number } }>;
                Assert(Array.isArray(elements) && elements.length === 6, `Expected 6 elements, got ${elements?.length}`);
                Assert(elements[1].BoundingBox?.X === 0.1, 'Expected normalized BoundingBox on Title element');
            } finally {
                await seeded.Cleanup();
            }
        },
    },
    {
        Id: 'document-layout-parsing.DLP4',
        Name: 'DocumentLayoutExtractor splits sections, drops headers/footers, keeps regions, and leaves PDF file-type default unchanged',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext) => {
            await KnowledgeHubMetadataEngine.Instance.Config(false, ctx.User, ctx.Provider);
            const pdfRow = KnowledgeHubMetadataEngine.Instance.ContentFileTypes.find(
                (ft) => ft.Name?.toUpperCase() === 'PDF',
            );
            Assert(Boolean(pdfRow), 'PDF ContentFileType row must exist');
            AssertEqual(pdfRow!.ExtractorKey, 'Pdf', 'PDF default ExtractorKey must remain Pdf (DocumentLayout is opt-in)');

            const seeded = await seedMockDocumentParserModel(ctx);
            try {
                const extractor = BaseContentExtractor.Resolve('DocumentLayout');
                Assert(Boolean(extractor), 'DocumentLayout extractor must resolve');

                const extracted = await extractor!.Extract({
                    Content: SAMPLE_PNG_BYTES,
                    FileType: 'png',
                    URL: 'https://example.test/it242-scan.png',
                    Parameters: {},
                    Tuning: ResolveTuning({ Tuning: { MaxDocumentLayoutPages: 5 } }),
                    Options: { ModelName: MOCK_MODEL_NAME },
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Signal: new AbortController().signal,
                    ReportProgress: () => undefined,
                });

                AssertEqual(extracted.Blocks.length, 2, 'Should split into 2 section blocks');
                AssertEqual(extracted.Blocks[0].Key, 'p1-s1', 'First section key');
                AssertEqual(extracted.Blocks[0].Title, 'Scanned Policy Brief', 'First section title');
                Assert(!extracted.Blocks[0].Text.includes('IT242 Running Header'), 'PageHeader must be dropped');
                AssertEqual(extracted.Blocks[1].Key, 'p1-s2', 'Second section key');
                AssertEqual(extracted.Blocks[1].Title, 'Budget Breakdown', 'Second section title');
                Assert(extracted.Blocks[1].Text.includes('| Hosting | $1,200 |'), 'Markdown table must stay intact');
                Assert(!extracted.Blocks[1].Text.includes('Page 1'), 'PageFooter must be dropped');
                const regions = extracted.Blocks[0].Extensions?.['DocumentLayout']?.['regions'] as unknown[];
                Assert(Array.isArray(regions) && regions.length === 2, 'First block should keep 2 bounding-box regions');
            } finally {
                await seeded.Cleanup();
            }
        },
    },
];

for (const check of DocumentLayoutParsingChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

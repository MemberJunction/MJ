/**
 * Dedicated unit tests for Finding 151 in `@memberjunction/ai-prompts`:
 *   (a) Default (`OmitMediaPayloadsInRunLog` unset/false) preserves inline base64 payloads untouched in `AIPromptRun.Messages`.
 *   (b) `OmitMediaPayloadsInRunLog: true` redacts inline `data:` / raw base64 payloads for
 *       `image_url`/`audio_url`/`video_url`/`file_url` while preserving `http(s)://`, `gs://`,
 *       `s3://`, `files/...`, `file-...`, and other provider file references intact.
 *   (c) `StrippedMediaAttachments` is populated on `AIPromptRunResult` through `ExecutePrompt`.
 *   (d) `InspectDriverFileCapabilities` logs errors via `LogError` instead of silently swallowing them.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const norm = (s: unknown): string => (s == null ? '' : String(s).trim().toLowerCase());
  const state = {
    vendorTypeDefinitions: [] as Array<{ ID: string; Name: string }>,
    vendors: [] as Array<{ ID: string; Name: string; CredentialTypeID?: string | null }>,
    modelTypes: [] as Array<{ ID: string; Name: string }>,
    configurations: [] as Array<{ ID: string; Name: string; ParentID: string | null }>,
    models: [] as Array<Record<string, unknown>>,
    modelVendors: [] as Array<Record<string, unknown>>,
    promptModels: [] as Array<Record<string, unknown>>,
    configuredDrivers: new Set<string>(),
  };
  const engine = {
    Config: vi.fn().mockResolvedValue(undefined),
    get VendorTypeDefinitions() { return state.vendorTypeDefinitions; },
    get Vendors() { return state.vendors; },
    get ModelTypes() { return state.modelTypes; },
    get Configurations() { return state.configurations; },
    get Models() { return state.models; },
    get ModelVendors() { return state.modelVendors; },
    get PromptModels() { return state.promptModels; },
    get InferenceProviderTypeID() { return state.vendorTypeDefinitions.find(v => v.Name === 'Inference Provider')?.ID; },
    IsInferenceProvider() { return true; },
    get ModelsByID() { return new Map(state.models.map(m => [norm(m.ID), m])); },
    get VendorsByID() { return new Map(state.vendors.map(v => [norm(v.ID), v])); },
    get ModelTypesByID() { return new Map(state.modelTypes.map(t => [norm(t.ID), t])); },
    get ConfigurationsByID() { return new Map(state.configurations.map(c => [norm(c.ID), c])); },
    get ModelVendorsByModelID() {
      const map = new Map<string, Array<Record<string, unknown>>>();
      for (const mv of state.modelVendors) {
        const k = norm(mv.ModelID);
        (map.get(k) ?? map.set(k, []).get(k)!).push(mv);
      }
      return map;
    },
    get PromptModelsByPromptID() {
      const map = new Map<string, Array<Record<string, unknown>>>();
      for (const pm of state.promptModels) {
        const k = norm(pm.PromptID);
        (map.get(k) ?? map.set(k, []).get(k)!).push(pm);
      }
      return map;
    },
    GetConfigurationChain() { return []; },
    HasCredentialBindings() { return false; },
    GetCredentialBindingsForTarget() { return []; },
  };
  const logErrorSpy = vi.fn();
  return { state, engine, logErrorSpy, getApiKey: (d: string) => (state.configuredDrivers.has(d) ? 'sk-test' : '') };
});

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, AIEngine: { Instance: h.engine } };
});
vi.mock('@memberjunction/ai', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, GetAIAPIKey: (d: string) => h.getApiKey(d) };
});
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, LogError: (...args: unknown[]) => h.logErrorSpy(...args) };
});
vi.mock('@memberjunction/credentials', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>().catch(() => ({}));
  return {
    ...actual,
    CredentialEngine: {
      Instance: {
        Config: vi.fn().mockResolvedValue(undefined),
        Credentials: [],
        getCredentialById: () => null,
        getCredential: vi.fn().mockResolvedValue({ values: {} }),
      },
    },
  };
});
vi.mock('cosmiconfig', () => ({ cosmiconfigSync: () => ({ search: () => null }) }));

import { AIPromptRunner } from '../AIPromptRunner';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJGlobal } from '@memberjunction/global';
import { BaseLLM, type ChatMessage, type ChatParams, type ChatResult, type ClassifyResult, type FileCapabilities, type SummarizeResult } from '@memberjunction/ai';
import type { IMetadataProvider } from '@memberjunction/core';
import { buildRealisticCatalog, DEFAULT_CONFIGURED_DRIVERS, MODEL_TYPE } from './__fixtures__/ai-metadata.fixtures';

class FakePromptRun {
  public ID = 'pr-media-1';
  public Messages: string | null = '';
  public Result: string | null = null;
  public ErrorMessage: string | null = null;
  public ErrorDetails: string | null = null;
  public ValidationSummary: string | null = null;
  public ValidationAttempts: string | null = null;
  public FinalValidationError: string | null = null;
  public CommonValidationError: string | null = null;
  public ModelSpecificResponseDetails: string | null = null;
  public TokensPrompt: number | null = null;
  public TokensCompletion: number | null = null;
  public TokensUsed: number | null = null;
  public Cost: number | null = null;
  public Success: boolean | null = null;
  public Status: string | null = null;
  public saveCount = 0;
  public LatestResult: { CompleteMessage: string } | null = null;
  public NewRecord(): boolean { return true; }
  public async Save(): Promise<boolean> {
    this.saveCount++;
    return true;
  }
}

function makePrompt(overrides: Partial<MJAIPromptEntityExtended> = {}): MJAIPromptEntityExtended {
  return {
    ID: 'prompt-media-1',
    Name: 'Media Redaction Test Prompt',
    Status: 'Active',
    TemplateID: null,
    SelectionStrategy: 'Default',
    AIModelTypeID: MODEL_TYPE.LLM,
    OutputType: 'string',
    OutputExample: null,
    ValidationBehavior: 'None',
    MaxRetries: 0,
    ParallelizationMode: 'None',
    RequireSpecificModels: false,
    ...overrides,
  } as MJAIPromptEntityExtended;
}

describe('AIPromptRunner media payload redaction, StrippedMediaAttachments & capability probe logging (Finding 151)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    h.logErrorSpy.mockClear();
    const catalog = buildRealisticCatalog();
    h.state.vendorTypeDefinitions = catalog.vendorTypeDefinitions;
    h.state.vendors = catalog.vendors;
    h.state.modelTypes = catalog.modelTypes;
    h.state.configurations = catalog.configurations;
    h.state.models = catalog.models as never;
    h.state.modelVendors = catalog.modelVendors as never;
    h.state.promptModels = catalog.promptModels as never;
    h.state.configuredDrivers = new Set(DEFAULT_CONFIGURED_DRIVERS);
    vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined as never);
  });

  it('(a) preserves inline base64 payloads untouched in AIPromptRun.Messages by default (OmitMediaPayloadsInRunLog unset or false)', async () => {
    const rawBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const b64 = Buffer.from(rawBytes).toString('base64');
    const dataUrl = `data:image/png;base64,${b64}`;

    const stubLlm = {
      GetFileCapabilities: (): FileCapabilities => ({
        SupportedMimeTypes: ['image/png'],
        MaxFileSize: 20 * 1024 * 1024, // 20 MiB test ceiling
        MaxFilesPerRequest: 10,
        HasFileAPI: false,
      }),
      ChatCompletion: vi.fn(async (): Promise<ChatResult> => ({
        success: true,
        statusText: 'OK',
        startTime: new Date(),
        endTime: new Date(),
        timeElapsed: 5,
        data: {
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
          usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
        },
        exception: null,
      })),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubLlm as never);

    const runUnset = new FakePromptRun();
    const paramsUnset = new AIPromptParams();
    paramsUnset.prompt = makePrompt();
    paramsUnset.provider = { GetEntityObject: async () => runUnset } as unknown as IMetadataProvider;
    paramsUnset.conversationMessages = [
      { role: 'user', content: [{ type: 'image_url', content: dataUrl, mimeType: 'image/png', fileName: 'pic.png' }] },
    ];

    const runner = new AIPromptRunner();
    const resUnset = await runner.ExecutePrompt<string>(paramsUnset);
    await runner.FlushPendingSaves();
    expect(resUnset.success).toBe(true);
    expect(runUnset.Messages).toContain(dataUrl);
    expect(runUnset.Messages).not.toContain('[omitted media payload:');

    const runFalse = new FakePromptRun();
    const paramsFalse = new AIPromptParams();
    paramsFalse.prompt = makePrompt();
    paramsFalse.OmitMediaPayloadsInRunLog = false;
    paramsFalse.provider = { GetEntityObject: async () => runFalse } as unknown as IMetadataProvider;
    paramsFalse.conversationMessages = [
      { role: 'user', content: [{ type: 'image_url', content: dataUrl, mimeType: 'image/png', fileName: 'pic.png' }] },
    ];

    const resFalse = await runner.ExecutePrompt<string>(paramsFalse);
    await runner.FlushPendingSaves();
    expect(resFalse.success).toBe(true);
    expect(runFalse.Messages).toContain(dataUrl);
  });

  it('(b) OmitMediaPayloadsInRunLog: true redacts inline data:/base64 for all media types while keeping http(s)://, gs://, s3://, and files/... references intact', async () => {
    const rawB64 = Buffer.from([10, 20, 30, 40, 50, 60]).toString('base64');
    const messages: ChatMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', content: 'Analyze media' },
          { type: 'image_url', content: `data:image/png;base64,${rawB64}`, mimeType: 'image/png' },
          { type: 'audio_url', content: rawB64, mimeType: 'audio/wav' },
          { type: 'video_url', content: `data:video/mp4;base64,${rawB64}`, mimeType: 'video/mp4' },
          { type: 'file_url', content: `data:application/pdf;base64,${rawB64}`, mimeType: 'application/pdf' },
          { type: 'image_url', content: 'https://cdn.example.com/chart.png', mimeType: 'image/png' },
          { type: 'image_url', content: 'http://media.example.com/photo.jpg', mimeType: 'image/jpeg' },
          { type: 'video_url', content: 'gs://my-bucket/clips/demo.mp4', mimeType: 'video/mp4' },
          { type: 'audio_url', content: 's3://my-bucket/audio/call.mp3', mimeType: 'audio/mpeg' },
          { type: 'file_url', content: 'files/abc123def456', mimeType: 'application/pdf' },
          { type: 'file_url', content: 'file-openai-9876', mimeType: 'application/pdf' },
        ],
      },
    ];

    const redacted = AIPromptRunner.RedactMediaPayloadsInMessages(messages);
    const blocks = redacted[0].content as Array<{ type: string; content: string }>;
    expect(blocks[0].content).toBe('Analyze media');
    expect(blocks[1].content).toBe('[omitted media payload: image/png, 6 bytes]');
    expect(blocks[2].content).toBe('[omitted media payload: audio/wav, 6 bytes]');
    expect(blocks[3].content).toBe('[omitted media payload: video/mp4, 6 bytes]');
    expect(blocks[4].content).toBe('[omitted media payload: application/pdf, 6 bytes]');
    // Provider & remote file references MUST remain intact
    expect(blocks[5].content).toBe('https://cdn.example.com/chart.png');
    expect(blocks[6].content).toBe('http://media.example.com/photo.jpg');
    expect(blocks[7].content).toBe('gs://my-bucket/clips/demo.mp4');
    expect(blocks[8].content).toBe('s3://my-bucket/audio/call.mp3');
    expect(blocks[9].content).toBe('files/abc123def456');
    expect(blocks[10].content).toBe('file-openai-9876');

    // End-to-end ExecutePrompt with OmitMediaPayloadsInRunLog: true sends real bytes to LLM and redacts run log
    let llmReceivedInline = '';
    let llmReceivedGsRef = '';
    const stubLlm = {
      GetFileCapabilities: (): FileCapabilities => ({
        SupportedMimeTypes: ['image/png', 'audio/wav', 'video/mp4', 'application/pdf'],
        MaxFileSize: 20 * 1024 * 1024, // 20 MiB test ceiling
        MaxFilesPerRequest: 20,
        HasFileAPI: true,
      }),
      ChatCompletion: vi.fn(async (chatParams: ChatParams): Promise<ChatResult> => {
        const userMsg = chatParams.messages.find(m => Array.isArray(m.content));
        const sentBlocks = userMsg?.content as Array<{ type: string; content: string }>;
        llmReceivedInline = sentBlocks[1].content;
        llmReceivedGsRef = sentBlocks[7].content;
        return {
          success: true,
          statusText: 'OK',
          startTime: new Date(),
          endTime: new Date(),
          timeElapsed: 5,
          data: {
            choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop', index: 0 }],
            usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
          },
          exception: null,
        };
      }),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubLlm as never);

    const runOptIn = new FakePromptRun();
    const params = new AIPromptParams();
    params.prompt = makePrompt();
    params.OmitMediaPayloadsInRunLog = true;
    params.provider = { GetEntityObject: async () => runOptIn } as unknown as IMetadataProvider;
    params.conversationMessages = messages;

    const runner = new AIPromptRunner();
    const res = await runner.ExecutePrompt<string>(params);
    await runner.FlushPendingSaves();
    expect(res.success).toBe(true);
    expect(llmReceivedInline).toBe(`data:image/png;base64,${rawB64}`);
    expect(llmReceivedGsRef).toBe('gs://my-bucket/clips/demo.mp4');
    expect(runOptIn.Messages).toContain('[omitted media payload: image/png, 6 bytes]');
    expect(runOptIn.Messages).toContain('[omitted media payload: audio/wav, 6 bytes]');
    expect(runOptIn.Messages).toContain('[omitted media payload: video/mp4, 6 bytes]');
    expect(runOptIn.Messages).toContain('[omitted media payload: application/pdf, 6 bytes]');
    expect(runOptIn.Messages).not.toContain(rawB64);
    expect(runOptIn.Messages).toContain('gs://my-bucket/clips/demo.mp4');
    expect(runOptIn.Messages).toContain('files/abc123def456');
  });

  it('(c) populates StrippedMediaAttachments on AIPromptRunResult through ExecutePrompt when driver lacks MIME support', async () => {
    const stubLlm = {
      GetFileCapabilities: (): FileCapabilities => ({
        SupportedMimeTypes: ['image/png'],
        MaxFileSize: 20 * 1024 * 1024, // 20 MiB test ceiling
        MaxFilesPerRequest: 10,
        HasFileAPI: false,
      }),
      ChatCompletion: vi.fn(async (): Promise<ChatResult> => ({
        success: true,
        statusText: 'OK',
        startTime: new Date(),
        endTime: new Date(),
        timeElapsed: 5,
        data: {
          choices: [{ message: { role: 'assistant', content: 'text-only fallback' }, finish_reason: 'stop', index: 0 }],
          usage: { promptTokens: 8, completionTokens: 3, totalTokens: 11 },
        },
        exception: null,
      })),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubLlm as never);

    const run = new FakePromptRun();
    const params = new AIPromptParams();
    params.prompt = makePrompt();
    params.provider = { GetEntityObject: async () => run } as unknown as IMetadataProvider;
    params.conversationMessages = [
      {
        role: 'user',
        content: [
          { type: 'video_url', content: 'data:video/mp4;base64,AAAA', mimeType: 'video/mp4', fileName: 'clip.mp4' },
        ],
      },
    ];

    const runner = new AIPromptRunner();
    const res = await runner.ExecutePrompt<string>(params);
    await runner.FlushPendingSaves();
    expect(res.success).toBe(true);
    expect(res.StrippedMediaAttachments).toHaveLength(1);
    expect(res.StrippedMediaAttachments![0]).toMatchObject({
      FileName: 'clip.mp4',
      MimeType: 'video/mp4',
    });
    expect(res.StrippedMediaAttachments![0].ModelName.length).toBeGreaterThan(0);
  });

  it('(d) InspectDriverFileCapabilities logs errors via LogError, skips constructors for text-only drivers, and instantiates overriding drivers via ClassFactory (Findings 151 & 180)', () => {
    const boom = new Error('driver constructor exploded');
    class BrokenDriverLLM {
      public GetFileCapabilities(): null {
        throw new Error('needs constructor state');
      }
    }
    const getRegSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration');
    const tryCreateSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'TryCreateInstance');
    getRegSpy.mockReturnValueOnce({ SubClass: BrokenDriverLLM } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);
    tryCreateSpy.mockImplementationOnce(() => {
      throw boom;
    });

    const snap = AIPromptRunner.InspectDriverFileCapabilities('BrokenDriverLLM');
    expect(snap.DriverResolved).toBe(false);
    expect(snap.SupportsFiles).toBe(false);
    expect(tryCreateSpy).toHaveBeenCalledWith(BaseLLM, 'BrokenDriverLLM', 'capability-probe');
    expect(h.logErrorSpy).toHaveBeenCalledTimes(1);
    expect(h.logErrorSpy.mock.calls[0][0]).toContain('BrokenDriverLLM');
    expect(h.logErrorSpy.mock.calls[0][2]).toBe(boom);

    // Side-effect-free probe: a driver that inherits BaseLLM.GetFileCapabilities() must NOT invoke its constructor or TryCreateInstance
    tryCreateSpy.mockClear();
    let ctorCalls = 0;
    class SocketOpeningTextOnlyLLM extends BaseLLM {
      constructor(apiKey: string) {
        super(apiKey);
        ctorCalls++;
        throw new Error('should never run constructor during capability probe');
      }
      protected nonStreamingChatCompletion(): Promise<ChatResult> {
        throw new Error('not implemented');
      }
      public SummarizeText(): Promise<SummarizeResult> {
        throw new Error('not implemented');
      }
      public ClassifyText(): Promise<ClassifyResult> {
        throw new Error('not implemented');
      }
    }
    getRegSpy.mockReturnValueOnce({ SubClass: SocketOpeningTextOnlyLLM } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);
    const textOnlySnap = AIPromptRunner.InspectDriverFileCapabilities('SocketOpeningTextOnlyLLM');
    expect(textOnlySnap.DriverResolved).toBe(true);
    expect(textOnlySnap.SupportsFiles).toBe(false);
    expect(ctorCalls).toBe(0);
    expect(tryCreateSpy).not.toHaveBeenCalled();

    // Driver overriding GetFileCapabilities() is instantiated cleanly via TryCreateInstance (no Object.create(proto))
    class OverridingMultimodalLLM extends BaseLLM {
      private readonly _initialized = true;
      public override GetFileCapabilities(): FileCapabilities {
        if (!this._initialized) {
          throw new Error('must be constructed via ClassFactory, not Object.create');
        }
        return {
          SupportedMimeTypes: ['image/png', 'application/pdf'],
          MaxFileSize: 10 * 1024 * 1024, // 10 MiB test ceiling
          MaxFilesPerRequest: 5,
          HasFileAPI: true,
        };
      }
      protected nonStreamingChatCompletion(): Promise<ChatResult> {
        throw new Error('not implemented');
      }
      public SummarizeText(): Promise<SummarizeResult> {
        throw new Error('not implemented');
      }
      public ClassifyText(): Promise<ClassifyResult> {
        throw new Error('not implemented');
      }
    }
    getRegSpy.mockReturnValueOnce({ SubClass: OverridingMultimodalLLM } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);
    tryCreateSpy.mockReturnValueOnce({
      Resolved: true,
      Instance: new OverridingMultimodalLLM('capability-probe'),
      RegisteredKey: 'OverridingMultimodalLLM',
    } as ReturnType<typeof MJGlobal.Instance.ClassFactory.TryCreateInstance>);

    const multimodalSnap = AIPromptRunner.InspectDriverFileCapabilities('OverridingMultimodalLLM');
    expect(tryCreateSpy).toHaveBeenCalledWith(BaseLLM, 'OverridingMultimodalLLM', 'capability-probe');
    expect(multimodalSnap.DriverResolved).toBe(true);
    expect(multimodalSnap.SupportsFiles).toBe(true);
    expect(multimodalSnap.SupportedMimeTypes).toEqual(['image/png', 'application/pdf']);
    expect(multimodalSnap.HasFileAPI).toBe(true);
    expect(h.logErrorSpy).toHaveBeenCalledTimes(1);
  });

  it('(e) redacts raw JPEG base64 starting with /9j/4AAQSkZJRg when OmitMediaPayloadsInRunLog is true and preserves it when false (Finding 167)', async () => {
    // Raw JPEG magic bytes (FF D8 FF E0 00 10 4A 46 49 46 00 01) encode to base64 starting with "/9j/4AAQSkZJRgAB"
    const jpegHeaderBytes = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const rawJpegBase64 = Buffer.from(jpegHeaderBytes).toString('base64');
    expect(rawJpegBase64.startsWith('/9j/4AAQSkZJRg')).toBe(true);

    const messages: ChatMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'image_url', content: rawJpegBase64, mimeType: 'image/jpeg', fileName: 'photo.jpg' },
          { type: 'file_url', content: 'file:///tmp/ref.pdf', mimeType: 'application/pdf' },
          { type: 'file_url', content: 'gemini://files/abc', mimeType: 'application/pdf' },
          { type: 'file_url', content: 'openai://files/xyz', mimeType: 'application/pdf' },
          { type: 'file_url', content: 'file_underscore_123', mimeType: 'application/pdf' },
        ],
      },
    ];

    const redacted = AIPromptRunner.RedactMediaPayloadsInMessages(messages);
    const blocks = redacted[0].content as Array<{ type: string; content: string }>;
    expect(blocks[0].content).toBe(`[omitted media payload: image/jpeg, ${jpegHeaderBytes.byteLength} bytes]`);
    expect(blocks[1].content).toBe('file:///tmp/ref.pdf');
    expect(blocks[2].content).toBe('gemini://files/abc');
    expect(blocks[3].content).toBe('openai://files/xyz');
    expect(blocks[4].content).toBe('file_underscore_123');

    const stubLlm = {
      GetFileCapabilities: (): FileCapabilities => ({
        SupportedMimeTypes: ['image/jpeg', 'application/pdf'],
        MaxFileSize: 20 * 1024 * 1024, // 20 MiB test ceiling
        MaxFilesPerRequest: 10,
        HasFileAPI: false,
      }),
      ChatCompletion: vi.fn(async (): Promise<ChatResult> => ({
        success: true,
        statusText: 'OK',
        startTime: new Date(),
        endTime: new Date(),
        timeElapsed: 5,
        data: {
          choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
          usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
        },
        exception: null,
      })),
    };
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubLlm as never);

    // Default (OmitMediaPayloadsInRunLog: false) preserves raw /9j/ JPEG base64 untouched
    const runDefault = new FakePromptRun();
    const paramsDefault = new AIPromptParams();
    paramsDefault.prompt = makePrompt();
    paramsDefault.OmitMediaPayloadsInRunLog = false;
    paramsDefault.provider = { GetEntityObject: async () => runDefault } as unknown as IMetadataProvider;
    paramsDefault.conversationMessages = [
      { role: 'user', content: [{ type: 'image_url', content: rawJpegBase64, mimeType: 'image/jpeg' }] },
    ];
    const runner = new AIPromptRunner();
    const resDefault = await runner.ExecutePrompt<string>(paramsDefault);
    await runner.FlushPendingSaves();
    expect(resDefault.success).toBe(true);
    expect(runDefault.Messages).toContain(rawJpegBase64);

    // Opt-in (OmitMediaPayloadsInRunLog: true) redacts raw /9j/ JPEG base64
    const runOptIn = new FakePromptRun();
    const paramsOptIn = new AIPromptParams();
    paramsOptIn.prompt = makePrompt();
    paramsOptIn.OmitMediaPayloadsInRunLog = true;
    paramsOptIn.provider = { GetEntityObject: async () => runOptIn } as unknown as IMetadataProvider;
    paramsOptIn.conversationMessages = [
      { role: 'user', content: [{ type: 'image_url', content: rawJpegBase64, mimeType: 'image/jpeg' }] },
    ];
    const resOptIn = await runner.ExecutePrompt<string>(paramsOptIn);
    await runner.FlushPendingSaves();
    expect(resOptIn.success).toBe(true);
    expect(runOptIn.Messages).not.toContain(rawJpegBase64);
    expect(runOptIn.Messages).toContain(`[omitted media payload: image/jpeg, ${jpegHeaderBytes.byteLength} bytes]`);
  });

  it('(f) OmitPromptAndResultInRunLog omits Messages/Result/sensitive error details from AIPromptRun when true while preserving telemetry & in-memory result, and leaves default unchanged (Finding 181)', async () => {
    const secretPromptText = 'HIDDEN_REJECTED_CONCEPT_SECRET_PROMPT_181';
    const secretTemplateValue = 'HIDDEN_TEMPLATE_DATA_TOKEN_181';
    const secretModelOutput = '{"decision":"same","matchedConceptId":"11111111-1111-4111-8111-111111111111","reason":"SECRET_OUTPUT_181"}';

    const makeLlm = (content: string, success = true, errorMessage?: string) => ({
      GetFileCapabilities: (): FileCapabilities | null => null,
      ChatCompletion: vi.fn(async (): Promise<ChatResult> => ({
        success,
        statusText: success ? 'OK' : 'Error',
        errorMessage,
        startTime: new Date(),
        endTime: new Date(),
        timeElapsed: 12,
        modelSpecificResponseDetails: { rawSnippet: content },
        data: {
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop', index: 0 }],
          usage: { promptTokens: 42, completionTokens: 18, totalTokens: 60, cost: 0.0025 },
        },
        exception: null,
      })),
    });

    // 1. Default (OmitPromptAndResultInRunLog unset and false): stores Messages and Result identically to before
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(makeLlm(secretModelOutput) as never);
    const runDefault = new FakePromptRun();
    const paramsDefault = new AIPromptParams();
    paramsDefault.prompt = makePrompt();
    paramsDefault.data = { SecretField: secretTemplateValue };
    paramsDefault.TemplateDataCapture = 'Full';
    paramsDefault.provider = { GetEntityObject: async () => runDefault } as unknown as IMetadataProvider;
    paramsDefault.conversationMessages = [{ role: 'user', content: secretPromptText }];

    const runner = new AIPromptRunner();
    const resDefault = await runner.ExecutePrompt<string>(paramsDefault);
    await runner.FlushPendingSaves();
    expect(resDefault.success).toBe(true);
    expect(resDefault.result).toBe(secretModelOutput);
    expect(runDefault.Messages).toContain(secretPromptText);
    expect(runDefault.Messages).toContain(secretTemplateValue);
    expect(runDefault.Result).toBe(secretModelOutput);

    const runFalse = new FakePromptRun();
    const paramsFalse = new AIPromptParams();
    paramsFalse.prompt = makePrompt();
    paramsFalse.OmitPromptAndResultInRunLog = false;
    paramsFalse.provider = { GetEntityObject: async () => runFalse } as unknown as IMetadataProvider;
    paramsFalse.conversationMessages = [{ role: 'user', content: secretPromptText }];
    const resFalse = await runner.ExecutePrompt<string>(paramsFalse);
    await runner.FlushPendingSaves();
    expect(resFalse.success).toBe(true);
    expect(runFalse.Messages).toContain(secretPromptText);
    expect(runFalse.Result).toBe(secretModelOutput);

    // 2. Opt-in (OmitPromptAndResultInRunLog: true): Messages = null, Result = null, telemetry & in-memory result preserved
    const runOmitted = new FakePromptRun();
    const paramsOmitted = new AIPromptParams();
    paramsOmitted.prompt = makePrompt();
    paramsOmitted.OmitPromptAndResultInRunLog = true;
    paramsOmitted.data = { SecretField: secretTemplateValue };
    paramsOmitted.TemplateDataCapture = 'Full';
    paramsOmitted.provider = { GetEntityObject: async () => runOmitted } as unknown as IMetadataProvider;
    paramsOmitted.conversationMessages = [{ role: 'user', content: secretPromptText }];

    const resOmitted = await runner.ExecutePrompt<string>(paramsOmitted);
    await runner.FlushPendingSaves();
    expect(resOmitted.success).toBe(true);
    expect(resOmitted.result).toBe(secretModelOutput);
    expect(resOmitted.rawResult).toBe(secretModelOutput);
    expect(runOmitted.saveCount).toBeGreaterThanOrEqual(2);
    expect(runOmitted.Messages).toBeNull();
    expect(runOmitted.Result).toBeNull();
    expect(runOmitted.ModelSpecificResponseDetails).toBeNull();
    expect(runOmitted.TokensPrompt).toBe(42);
    expect(runOmitted.TokensCompletion).toBe(18);
    expect(runOmitted.TokensUsed).toBe(60);
    expect(runOmitted.Cost).toBe(0.0025);
    expect(runOmitted.Success).toBe(true);
    expect(runOmitted.Status).toBe('Completed');

    // 3. Opt-in failure path: sensitive provider error text is NOT written to AIPromptRun columns
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(
      makeLlm('', false, `Provider rejected input containing ${secretPromptText}`) as never,
    );
    const runOmittedErr = new FakePromptRun();
    const paramsOmittedErr = new AIPromptParams();
    paramsOmittedErr.prompt = makePrompt();
    paramsOmittedErr.OmitPromptAndResultInRunLog = true;
    paramsOmittedErr.provider = { GetEntityObject: async () => runOmittedErr } as unknown as IMetadataProvider;
    paramsOmittedErr.conversationMessages = [{ role: 'user', content: secretPromptText }];

    const resOmittedErr = await runner.ExecutePrompt<string>(paramsOmittedErr);
    await runner.FlushPendingSaves();
    expect(resOmittedErr.success).toBe(false);
    expect(runOmittedErr.Messages).toBeNull();
    expect(runOmittedErr.Result).toBeNull();
    expect(runOmittedErr.ErrorMessage ?? '').not.toContain(secretPromptText);
    expect(runOmittedErr.ErrorDetails ?? '').not.toContain(secretPromptText);
    expect(runOmittedErr.ValidationSummary).toBeNull();
  });

  it('(g) InspectDriverFileCapabilities probes the declaring superclass when a subclass inherits GetFileCapabilities without overriding it, avoiding VertexLLM-style JSON credential constructor crashes (Finding 183)', () => {
    class BaseMultimodalDriverLLM extends BaseLLM {
      public override GetFileCapabilities(): FileCapabilities {
        return {
          SupportedMimeTypes: ['image/png', 'application/pdf'],
          MaxFileSize: 20 * 1024 * 1024, // 20 MiB test ceiling
          MaxFilesPerRequest: 10,
          HasFileAPI: true,
        };
      }
      protected nonStreamingChatCompletion(): Promise<ChatResult> {
        throw new Error('not implemented');
      }
      public SummarizeText(): Promise<SummarizeResult> {
        throw new Error('not implemented');
      }
      public ClassifyText(): Promise<ClassifyResult> {
        throw new Error('not implemented');
      }
    }

    let subclassCtorCalls = 0;
    class JsonCredentialSubclassLLM extends BaseMultimodalDriverLLM {
      constructor(credentialsJson: string) {
        subclassCtorCalls++;
        JSON.parse(credentialsJson); // Mimics VertexLLM throwing on non-JSON 'capability-probe'
        super(credentialsJson);
      }
    }

    const getRegSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration');
    const getAllRegsSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetAllRegistrations');
    const tryCreateSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'TryCreateInstance');

    getRegSpy.mockReturnValueOnce({ SubClass: JsonCredentialSubclassLLM, Key: 'JsonCredentialSubclassLLM' } as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);
    getAllRegsSpy.mockReturnValueOnce([
      { SubClass: BaseMultimodalDriverLLM, Key: 'BaseMultimodalDriverLLM' },
      { SubClass: JsonCredentialSubclassLLM, Key: 'JsonCredentialSubclassLLM' },
    ] as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetAllRegistrations>);
    tryCreateSpy.mockReturnValueOnce({
      Resolved: true,
      Instance: new BaseMultimodalDriverLLM('capability-probe'),
    } as ReturnType<typeof MJGlobal.Instance.ClassFactory.TryCreateInstance>);

    const snap = AIPromptRunner.InspectDriverFileCapabilities('JsonCredentialSubclassLLM');
    expect(subclassCtorCalls).toBe(0);
    expect(tryCreateSpy).toHaveBeenCalledWith(BaseLLM, 'BaseMultimodalDriverLLM', 'capability-probe');
    expect(h.logErrorSpy).not.toHaveBeenCalled();
    expect(snap.DriverResolved).toBe(true);
    expect(snap.SupportsFiles).toBe(true);
    expect(snap.SupportedMimeTypes).toEqual(['image/png', 'application/pdf']);
    expect(snap.HasFileAPI).toBe(true);
  });
});

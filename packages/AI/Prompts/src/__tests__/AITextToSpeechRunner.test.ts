import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { UserInfo } from '@memberjunction/core';
import {
  AudioModel,
  BaseTextToSpeech,
  BuildCancellationErrorInfo,
  ErrorAnalyzer,
  ModelUsage,
  PronounciationDictionary,
  SpeechResult,
  TextToSpeechParams,
  VoiceInfo,
} from '@memberjunction/ai';
import { VENDOR } from '@memberjunction/unit-testing';
import { MediaHarness } from './__fixtures__/media-runner.harness';
import { AnLLMModelID, LoadMediaCatalog, USAGE_TYPE } from './__fixtures__/media-runner.catalog';
import type { MediaCatalogSpec } from './__fixtures__/media-runner.catalog';
import { AITextToSpeechRunner } from '../audio/AITextToSpeechRunner';
import type { AITextToSpeechRunParams } from '../audio/audio-runner.types';
import type { AIPromptParams, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';

// ---------------------------------------------------------------------------
// Mocks: the engine, the default provider, keys and credentials all come from the shared harness.
// ---------------------------------------------------------------------------
type Harness = typeof import('./__fixtures__/media-runner.harness');

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/aiengine')>();
  const { MediaHarness: harness } = await vi.importActual<Harness>('./__fixtures__/media-runner.harness');
  return { ...actual, AIEngine: { Instance: harness.Engine } };
});

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/ai-engine-base')>();
  const { MediaHarness: harness } = await vi.importActual<Harness>('./__fixtures__/media-runner.harness');
  return { ...actual, AIEngineBase: { Instance: harness.EngineBase } };
});

vi.mock('@memberjunction/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/ai')>();
  const { MediaHarness: harness } = await vi.importActual<Harness>('./__fixtures__/media-runner.harness');
  return { ...actual, GetAIAPIKey: (driverClass: string, keys?: Array<{ driverClass: string; apiKey: string }>) => harness.GetAPIKey(driverClass, keys) };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  const { MediaHarness: harness } = await vi.importActual<Harness>('./__fixtures__/media-runner.harness');
  /** Every run row is created through the default provider, so the tests read rows from the fake one. */
  class TestMetadata {
    public static get Provider() { return harness.Provider; }
  }
  return { ...actual, Metadata: TestMetadata };
});

vi.mock('@memberjunction/credentials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/credentials')>();
  const { MediaHarness: harness } = await vi.importActual<Harness>('./__fixtures__/media-runner.harness');
  return { ...actual, CredentialEngine: { Instance: harness.CredentialEngine } };
});

// ---------------------------------------------------------------------------
// Scripted TTS drivers, registered with the ClassFactory under their driver keys.
// ---------------------------------------------------------------------------
const DRIVER_A = 'TTSRunnerTestDriverA';
const DRIVER_B = 'TTSRunnerTestDriverB';

/** MP3 audio (an ID3 header) whose base 64 must never reach the run row. */
const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.from('SECRET-AUDIO-BYTES')]);

interface SpeechCall {
  Driver: string;
  APIKey: string;
  Params: TextToSpeechParams;
}

const calls: SpeechCall[] = [];
let respond: (driver: string, params: TextToSpeechParams) => SpeechResult | Promise<SpeechResult>;

/** When set, building a driver throws this, as an SDK client's constructor can. */
let constructorFailure: string | undefined;

function spoken(usage?: ModelUsage): SpeechResult {
  const result = new SpeechResult();
  result.success = true;
  result.data = AUDIO;
  result.content = AUDIO.toString('base64');
  result.usage = usage;
  return result;
}

/** A failure from a driver that reports only a message, and leaves it unclassified. */
function failed(message: string): SpeechResult {
  const result = new SpeechResult();
  result.success = false;
  result.errorMessage = message;
  return result;
}

/**
 * An error shaped as a provider SDK throws one: its message, and its HTTP status where that SDK keeps
 * it (`status` for the OpenAI and Groq SDKs, `statusCode` for ElevenLabs'; the HeyGen driver hands
 * the analyzer `status`).
 */
function sdkError(message: string, fields: { status?: number; statusCode?: number }): Error {
  return Object.assign(new Error(message), fields);
}

/** A failure the way the shipped drivers report one: the message, and the analyzer's reading of the SDK's error. */
function rejected(error: Error): SpeechResult {
  const result = failed(error.message);
  result.errorInfo = ErrorAnalyzer.AnalyzeError(error, 'Test vendor');
  return result;
}

/** A driver call that never answers. */
function hangs(): Promise<SpeechResult> {
  return new Promise<SpeechResult>(() => undefined);
}

/**
 * A driver call that honors its params' `CancellationToken` as the shipped drivers do: it answers
 * only when the signal aborts, with the failure classified as the abort's cause.
 */
function answersOnAbort(params: TextToSpeechParams): Promise<SpeechResult> {
  return new Promise<SpeechResult>(resolve => {
    params.CancellationToken?.addEventListener('abort', () => {
      const result = failed('The request was aborted');
      result.errorInfo = BuildCancellationErrorInfo({ signal: params.CancellationToken, provider: 'Test vendor' });
      resolve(result);
    }, { once: true });
  });
}

/** Request errors the shipped drivers return, with the status their SDKs keep. */
const INVALID_VOICE_400 = sdkError(
  "400 Invalid value: 'bogus'. Supported values are: 'alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer' and 'verse'.",
  { status: 400 },
);
const VOICE_NOT_FOUND_400 = sdkError(
  'Status code: 400\nBody: {\n  "detail": {\n    "status": "voice_not_found",\n    "message": "A voice with the voice_id bogus was not found."\n  }\n}',
  { statusCode: 400 },
);
const INVALID_SETTINGS_422 = sdkError(
  'UnprocessableEntityError\nStatus code: 422\nBody: {\n  "detail": [\n    {\n      "loc": ["body", "voice_settings", "stability"],\n      "msg": "Input should be less than or equal to 1",\n      "type": "less_than_equal"\n    }\n  ]\n}',
  { statusCode: 422 },
);
const HTTP_CLIENT_400 = sdkError('Request failed with status code 400', { status: 400 });

abstract class ScriptedTextToSpeech extends BaseTextToSpeech {
  constructor(private readonly key: string, private readonly driverKey: string) {
    super(key);
    if (constructorFailure) {
      throw new Error(constructorFailure);
    }
  }

  public async CreateSpeech(params: TextToSpeechParams): Promise<SpeechResult> {
    calls.push({ Driver: this.driverKey, APIKey: this.key, Params: params });
    return respond(this.driverKey, params);
  }

  public async GetVoices(): Promise<VoiceInfo[]> {
    return [];
  }

  public async GetModels(): Promise<AudioModel[]> {
    return [];
  }

  public async GetPronounciationDictionaries(): Promise<PronounciationDictionary[]> {
    return [];
  }

  public async GetSupportedMethods(): Promise<string[]> {
    return ['CreateSpeech'];
  }
}

class TestDriverA extends ScriptedTextToSpeech {
  constructor(apiKey: string) { super(apiKey, DRIVER_A); }
}
class TestDriverB extends ScriptedTextToSpeech {
  constructor(apiKey: string) { super(apiKey, DRIVER_B); }
}
MJGlobal.Instance.ClassFactory.Register(BaseTextToSpeech, TestDriverA, DRIVER_A, 1000);
MJGlobal.Instance.ClassFactory.Register(BaseTextToSpeech, TestDriverB, DRIVER_B, 1000);

// ---------------------------------------------------------------------------
// Catalog: a primary model served by two vendors, and a second model.
// ---------------------------------------------------------------------------
const TTS_TYPE_ID = 'C2B2C2B2-0000-4000-8000-000000000001';
const PRIMARY_ID = 'C2B2C2B2-0000-4000-8000-0000000000A1';
const SECONDARY_ID = 'C2B2C2B2-0000-4000-8000-0000000000A2';
const PROMPT_ID = 'C2B2C2B2-0000-4000-8000-0000000000F1';

const contextUser = new UserInfo(undefined, { ID: 'user-001', Name: 'Test User', Email: 'test@example.com' });

function loadCatalog(failoverStrategy: MediaCatalogSpec['FailoverStrategy'] = 'SameModelDifferentVendor'): void {
  LoadMediaCatalog(MediaHarness, {
    ModelTypeID: TTS_TYPE_ID,
    ModelTypeName: 'TTS',
    PromptID: PROMPT_ID,
    PromptName: AITextToSpeechRunner.DEFAULT_PROMPT_NAME,
    FailoverStrategy: failoverStrategy,
    Models: [
      {
        ID: PRIMARY_ID, Name: 'Primary TTS Model', PowerRank: 20, PromptPriority: 10,
        Vendors: [
          { VendorID: VENDOR.OpenAI, Vendor: 'OpenAI', DriverClass: DRIVER_A, APIName: 'tts-primary', Priority: 10 },
          { VendorID: VENDOR.Google, Vendor: 'Google', DriverClass: DRIVER_B, APIName: 'tts-primary-google', Priority: 5 },
        ],
      },
      {
        ID: SECONDARY_ID, Name: 'Secondary TTS Model', PowerRank: 10, PromptPriority: 5,
        Vendors: [{ VendorID: VENDOR.Groq, Vendor: 'Groq', DriverClass: DRIVER_A, APIName: 'tts-secondary', Priority: 10 }],
      },
    ],
  });
}

function speechParams(overrides: Partial<AITextToSpeechRunParams> = {}): AITextToSpeechRunParams {
  return { text: 'Héllo 👋', voice: 'alloy', ContextUser: contextUser, ...overrides };
}

describe('AITextToSpeechRunner', () => {
  let runner: AITextToSpeechRunner;

  beforeEach(() => {
    MediaHarness.Reset();
    loadCatalog();
    calls.length = 0;
    respond = () => spoken();
    constructorFailure = undefined;
    runner = new AITextToSpeechRunner();
  });

  it('requires TTS models', () => {
    expect(runner.RequiredModelType).toBe('TTS');
  });

  it('passes CredentialScope through to the base runner params (BaseMediaRunner.buildPromptParams)', () => {
    // Dropped here, a RuntimeOnly media run would gate and resolve credentials as 'Any' and spend platform keys.
    const prompt = { ID: PROMPT_ID, Name: 'Default Text To Speech' } as unknown as MJAIPromptEntityExtended;
    const build = (runner as unknown as {
      buildPromptParams(params: AITextToSpeechRunParams, prompt: MJAIPromptEntityExtended): AIPromptParams;
    }).buildPromptParams.bind(runner);
    const apiKeys = [{ driverClass: DRIVER_A, apiKey: 'caller-key' }];

    const scoped = build(speechParams({ APIKeys: apiKeys, CredentialScope: 'RuntimeOnly' }), prompt);
    expect(scoped.CredentialScope).toBe('RuntimeOnly');
    expect(scoped.apiKeys).toBe(apiKeys);
    expect(scoped.prompt).toBe(prompt);

    expect(build(speechParams(), prompt).CredentialScope).toBeUndefined();
  });

  describe('a successful call', () => {
    it('speaks through the top-priority model and returns the audio', async () => {
      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(true);
      expect(result.SpeechResult?.data).toEqual(AUDIO);
      expect(result.ModelID).toBe(PRIMARY_ID);
      expect(result.ModelName).toBe('Primary TTS Model');
      expect(result.DriverClass).toBe(DRIVER_A);
      expect(calls).toHaveLength(1);
      expect(calls[0].Params).toMatchObject({ text: 'Héllo 👋', voice: 'alloy', model_id: 'tts-primary' });
      expect(Object.keys(calls[0].Params)).not.toContain('ContextUser');
      expect(Object.keys(calls[0].Params)).not.toContain('APIKeys');
    });

    it('writes the run row with the characters sent in the Characters measure', async () => {
      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(run?.ID).toBe(result.PromptRunID);
      expect(run?.PromptID).toBe(PROMPT_ID);
      expect(run?.ModelID).toBe(PRIMARY_ID);
      expect(run?.Status).toBe('Completed');
      expect(run?.Success).toBe(true);
      // 'Héllo 👋' is 7 characters (code points), though 8 UTF-16 units.
      expect(run?.UsageTypeID).toBe(USAGE_TYPE.Characters);
      expect(run?.InputUnitsUsed).toBe(7);
      expect(run?.OutputUnitsUsed).toBe(0);
      expect(run?.TokensUsed).toBeUndefined();
      expect(run?.Cost).toBeUndefined();
    });

    it('describes the audio on the run row without storing it', async () => {
      await runner.RunTextToSpeech(speechParams({ AgentRunID: 'agent-run-1' }));
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(JSON.parse(String(run?.Messages))).toEqual({
        Operation: 'CreateSpeech', Text: 'Héllo 👋', Voice: 'alloy', Characters: 7, AgentRunID: 'agent-run-1',
      });
      expect(JSON.parse(String(run?.Result))).toEqual({ Format: 'mp3', Bytes: AUDIO.byteLength, DurationSeconds: null });
      expect(JSON.stringify(run)).not.toContain(AUDIO.toString('base64'));
      expect(JSON.stringify(run)).not.toContain('SECRET-AUDIO-BYTES');
    });

    it('records a driver-reported Characters usage on the run row (ElevenLabs, #4865)', async () => {
      respond = () => spoken(ModelUsage.ForMedia('Characters', 7, 0));

      await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(run?.UsageTypeID).toBe(USAGE_TYPE.Characters);
      expect(run?.InputUnitsUsed).toBe(7);
      expect(run?.OutputUnitsUsed).toBe(0);
    });

    it("records the driver's own measure when it reports one, not the character count", async () => {
      respond = () => spoken(ModelUsage.ForMedia('Seconds', 0, 3.5));

      await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(run?.UsageTypeID).toBe(USAGE_TYPE.Seconds);
      expect(run?.OutputUnitsUsed).toBe(3.5);
      expect(JSON.parse(String(run?.Result)).DurationSeconds).toBe(3.5);
    });

    it('records the parent run and the agent, and hands the row ID over before the model call', async () => {
      const createdBeforeCall: Array<{ ID: string; DriverCalls: number }> = [];

      const result = await runner.RunTextToSpeech(speechParams({
        ParentRunID: 'parent-run-1',
        AgentID: 'agent-1',
        OnPromptRunCreated: (id: string) => { createdBeforeCall.push({ ID: id, DriverCalls: calls.length }); },
      }));
      await runner.WaitForPendingPromptRunSaves();

      expect(MediaHarness.LastRun?.ParentID).toBe('parent-run-1');
      expect(MediaHarness.LastRun?.AgentID).toBe('agent-1');
      expect(createdBeforeCall).toEqual([{ ID: result.PromptRunID, DriverCalls: 0 }]);
    });
  });

  describe('failover', () => {
    it("fails over to the model's other vendor when the driver reports an outage", async () => {
      respond = driver => (driver === DRIVER_A ? failed('503 Service Unavailable') : spoken());

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      expect(calls.map(c => c.Params.model_id)).toEqual(['tts-primary', 'tts-primary-google']);
      expect(result.Success).toBe(true);
      expect(result.ModelID).toBe(PRIMARY_ID);
      expect(result.DriverClass).toBe(DRIVER_B);
      expect(MediaHarness.LastRun?.FailoverAttempts).toBe(1);
    });

    it('SameModelDifferentVendor never moves to another model, whose voices differ', async () => {
      respond = () => failed('503 Service Unavailable');

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      expect(calls.map(c => c.Params.model_id)).toEqual(['tts-primary', 'tts-primary-google']);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('503 Service Unavailable');
      expect(MediaHarness.LastRun?.Status).toBe('Failed');
    });

    it('a pinned model fails over only within its own vendors, even under NextBestModel', async () => {
      loadCatalog('NextBestModel');
      respond = driver => (driver === DRIVER_A ? failed('503 Service Unavailable') : failed('Rate limit exceeded'));

      const result = await runner.RunTextToSpeech(speechParams({ ModelID: PRIMARY_ID }));

      expect(calls.map(c => c.Params.model_id)).toEqual(['tts-primary', 'tts-primary-google']);
      expect(result.Success).toBe(false);
    });

    it('NextBestModel reaches the next model when the first one fails', async () => {
      loadCatalog('NextBestModel');
      respond = (_driver, params) => (params.model_id === 'tts-secondary' ? spoken() : failed('503 Service Unavailable'));

      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(true);
      expect(result.ModelID).toBe(SECONDARY_ID);
    });

    it('a driver that reports only a message is classified by the message', async () => {
      respond = () => failed('Invalid JSON in request body');

      const result = await runner.RunTextToSpeech(speechParams());

      expect(calls).toHaveLength(1);
      expect(result.Success).toBe(false);
    });
  });

  describe('failover, on the failures the shipped drivers report', () => {
    it.each([
      ['an invalid voice (OpenAI, 400)', INVALID_VOICE_400],
      ['an unknown voice (ElevenLabs, 400)', VOICE_NOT_FOUND_400],
      ['invalid voice settings (ElevenLabs, 422)', INVALID_SETTINGS_422],
      ['a rejected request (HeyGen, 400)', HTTP_CLIENT_400],
    ])('%s does not fail over: another vendor would reject it too', async (_name, error) => {
      respond = () => rejected(error);

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      expect(calls.map(c => c.Driver)).toEqual([DRIVER_A]);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe(error.message);
      expect(MediaHarness.LastRun?.Status).toBe('Failed');
      // The one failed call is counted as an attempt; one driver call is what shows there was no failover.
      expect(MediaHarness.LastRun?.FailoverAttempts).toBe(1);
    });

    it.each([
      ['an outage (503)', sdkError('Request failed with status code 503', { status: 503 })],
      ['a rate limit (429)', sdkError('429 Rate limit reached for requests', { status: 429 })],
      ['a server error (500)', sdkError('500 The server had an error while processing your request.', { status: 500 })],
      ['a gateway error (502)', sdkError('Status code: 502\nBody: "Bad Gateway"', { statusCode: 502 })],
    ])("%s fails over to the model's other vendor", async (_name, error) => {
      respond = driver => (driver === DRIVER_A ? rejected(error) : spoken());

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      expect(calls.map(c => c.Driver)).toEqual([DRIVER_A, DRIVER_B]);
      expect(result.Success).toBe(true);
      expect(result.DriverClass).toBe(DRIVER_B);
      expect(MediaHarness.LastRun?.FailoverAttempts).toBe(1);
    });
  });

  describe('what a failed call records', () => {
    it.each([
      ['with failover off', 'None', () => failed('503 Service Unavailable')],
      ['when the failure is not eligible for failover', 'SameModelDifferentVendor', () => rejected(INVALID_VOICE_400)],
    ] as const)("is not billed for the characters it sent, %s", async (_name, strategy, failure) => {
      loadCatalog(strategy);
      respond = failure;

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      // These paths hand the driver's failed result back, so there is an output the count could read.
      expect(result.SpeechResult?.success).toBe(false);
      expect(calls).toHaveLength(1);
      expect(MediaHarness.LastRun?.Status).toBe('Failed');
      expect(MediaHarness.LastRun?.UsageTypeID).toBeUndefined();
      expect(MediaHarness.LastRun?.InputUnitsUsed).toBeUndefined();
    });

    it('finalizes the run row as failed when the call throws after the row exists', async () => {
      loadCatalog('None');
      constructorFailure = 'The SDK client could not be created';

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('The SDK client could not be created');
      expect(result.PromptRunID).toBe(run?.ID);
      expect(run?.Status).toBe('Failed');
      expect(run?.Success).toBe(false);
      expect(run?.ErrorMessage).toBe('The SDK client could not be created');
    });
  });

  describe('API names', () => {
    it("leaves model_id unset for a model with no API name, so the driver uses its default", async () => {
      MediaHarness.State.Models.forEach(m => m.ModelVendors.forEach(mv => {
        if (mv.APIName === 'tts-primary') {
          mv.APIName = null;
        }
      }));

      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].Params.model_id).toBeUndefined();
    });
  });

  describe('timeout and cancellation', () => {
    it("fails a call over to the model's other vendor when it exceeds TimeoutMS", async () => {
      respond = driver => (driver === DRIVER_A ? hangs() : spoken());

      const result = await runner.RunTextToSpeech(speechParams({ TimeoutMS: 25 }));
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(calls.map(c => c.Driver)).toEqual([DRIVER_A, DRIVER_B]);
      expect(result.Success).toBe(true);
      expect(result.DriverClass).toBe(DRIVER_B);
      expect(run?.FailoverAttempts).toBe(1);
      expect(JSON.parse(String(run?.FailoverErrors))).toMatchObject([{ errorType: 'NetworkError' }]);
      expect(Object.keys(calls[0].Params)).not.toContain('TimeoutMS');
      // The timed-out request is torn down: its driver was handed the bound's signal, now aborted.
      expect(calls[0].Params.CancellationToken).toBeInstanceOf(AbortSignal);
      expect(calls[0].Params.CancellationToken?.aborted).toBe(true);
      expect(calls[1].Params.CancellationToken?.aborted).toBe(false);
    });

    it('fails with a timeout error when every vendor exceeds TimeoutMS', async () => {
      respond = () => hangs();

      const result = await runner.RunTextToSpeech(speechParams({ TimeoutMS: 25 }));
      await runner.WaitForPendingPromptRunSaves();

      expect(calls).toHaveLength(2);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/exceeded its configured TimeoutMS \(25ms\)/);
      expect(MediaHarness.LastRun?.Status).toBe('Failed');
    });

    it('refuses a call whose token is already cancelled, before a run row exists', async () => {
      const controller = new AbortController();
      controller.abort();

      const result = await runner.RunTextToSpeech(speechParams({ CancellationToken: controller.signal }));

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('The TTS call was cancelled before it started');
      expect(calls).toHaveLength(0);
      expect(MediaHarness.State.Runs).toHaveLength(0);
    });

    it.each([
      ['with no TimeoutMS', undefined],
      ['with a TimeoutMS the call is still within', 5000],
    ])('ends a call cancelled while it runs, %s, without failing over', async (_name, timeoutMS) => {
      const controller = new AbortController();
      respond = () => {
        setTimeout(() => controller.abort(), 10);
        return hangs();
      };

      const result = await runner.RunTextToSpeech(speechParams({ CancellationToken: controller.signal, TimeoutMS: timeoutMS }));
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      expect(calls).toHaveLength(1);
      expect(run?.FailoverAttempts).toBe(0);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('The TTS call was cancelled');
      expect(run?.Status).toBe('Cancelled');
      expect(run?.Cancelled).toBe(true);
      expect(run?.CancellationReason).toBe('user_requested');
    });

    it("hands the driver the bound's signal, which aborts when the caller cancels", async () => {
      const controller = new AbortController();
      respond = (_driver, params) => {
        setTimeout(() => controller.abort(), 10);
        return answersOnAbort(params);
      };

      const result = await runner.RunTextToSpeech(speechParams({ CancellationToken: controller.signal, TimeoutMS: 5000 }));
      await runner.WaitForPendingPromptRunSaves();
      const run = MediaHarness.LastRun;

      const signal = calls[0].Params.CancellationToken;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal).not.toBe(controller.signal);
      expect(signal?.aborted).toBe(true);
      expect(calls).toHaveLength(1);
      expect(result.ErrorMessage).toBe('The TTS call was cancelled');
      expect(run?.Status).toBe('Cancelled');
      expect(run?.FailoverAttempts).toBe(0);
    });

    it('records a cancellation the driver reports as Cancelled, without failing over', async () => {
      respond = () => {
        const result = failed('Request was aborted.');
        result.errorInfo = BuildCancellationErrorInfo({ provider: 'Test vendor' });
        return result;
      };

      const result = await runner.RunTextToSpeech(speechParams());
      await runner.WaitForPendingPromptRunSaves();

      expect(calls).toHaveLength(1);
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toBe('The TTS call was cancelled');
      expect(MediaHarness.LastRun?.Status).toBe('Cancelled');
    });

    it('does not try the next vendor once the caller has cancelled', async () => {
      const controller = new AbortController();
      respond = () => {
        controller.abort();
        return failed('503 Service Unavailable');
      };

      const result = await runner.RunTextToSpeech(speechParams({ CancellationToken: controller.signal }));
      await runner.WaitForPendingPromptRunSaves();

      expect(calls.map(c => c.Driver)).toEqual([DRIVER_A]);
      expect(result.Success).toBe(false);
      expect(MediaHarness.LastRun?.Status).toBe('Cancelled');
    });
  });

  describe('refusals', () => {
    it('refuses a model of another type', async () => {
      const result = await runner.RunTextToSpeech(speechParams({ ModelID: AnLLMModelID(MediaHarness) }));

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/this runner requires "TTS"/);
      expect(calls).toHaveLength(0);
      expect(MediaHarness.State.Runs).toHaveLength(0);
    });

    it('fails clearly, without a run row, when no candidate has a key', async () => {
      MediaHarness.State.ConfiguredDrivers.clear();

      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/No TTS model has credentials available for prompt 'Default Text To Speech'/);
      expect(result.ErrorMessage).toContain(DRIVER_A);
      expect(calls).toHaveLength(0);
      expect(MediaHarness.State.Runs).toHaveLength(0);
    });

    it("passes the caller's key to the driver of its class", async () => {
      MediaHarness.State.ConfiguredDrivers.clear();

      const result = await runner.RunTextToSpeech(speechParams({ APIKeys: [{ driverClass: DRIVER_A, apiKey: 'caller-key' }] }));

      expect(result.Success).toBe(true);
      expect(calls[0].APIKey).toBe('caller-key');
    });

    it('refuses empty text without creating a run', async () => {
      const result = await runner.RunTextToSpeech(speechParams({ text: '   ' }));

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/Text to speak is required/);
      expect(MediaHarness.State.Runs).toHaveLength(0);
    });

    it('fails clearly when the default carrier prompt is missing', async () => {
      MediaHarness.State.Prompts = [];

      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/'Default Text To Speech' prompt was not found/);
    });

    it('fails over past a driver class nothing is registered for', async () => {
      loadCatalog('NextBestModel');
      MediaHarness.State.Models.forEach(m => m.ModelVendors.forEach(mv => {
        if (mv.DriverClass === DRIVER_A) {
          mv.DriverClass = 'UnregisteredTTSDriver';
        }
      }));
      MediaHarness.State.ConfiguredDrivers.add('UnregisteredTTSDriver');

      const result = await runner.RunTextToSpeech(speechParams());

      expect(result.Success).toBe(true);
      expect(result.DriverClass).toBe(DRIVER_B);
    });
  });

  describe('vendor pinning', () => {
    it('prefers VendorID when a model has multiple vendors and strips VendorID from driver params', async () => {
      const result = await runner.RunTextToSpeech(
        speechParams({ ModelID: PRIMARY_ID, VendorID: VENDOR.Google }),
      );

      expect(result.Success).toBe(true);
      expect(result.DriverClass).toBe(DRIVER_B);
      expect(calls).toHaveLength(1);
      expect(calls[0].Params.model_id).toBe('tts-primary-google');
      expect('VendorID' in calls[0].Params).toBe(false);
    });
  });
});

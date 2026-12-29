/**
 * realtime-deterministic.checks.ts — the 'realtime-deterministic' bundle (RD1–RD20).
 *
 * Domain 10 deterministic legs — NO live sessions, NO sidecar, NO model calls:
 *  - realtime metadata integrity: agent channels (RD1), Realtime model → vendor DriverClass
 *    wiring (RD2), the co-agent pairing junction (RD3) — each skips (SkipCheck) when the
 *    deployment has not seeded that slice,
 *  - agent-session row lifecycle via a tagged fixture (RD4) — also PINS the fact that agent
 *    sessions have NO *EntityServer invariants (a direct Save bypasses SessionManager entirely),
 *  - the bridge *EntityServer invariants from the Realtime Bridges guide, exercised through real
 *    Save() attempts: provider SupportedFeatures/DriverClass gates (RD5) and session-bridge
 *    outbound-target / status-timestamp / close-reason coherence (RD6),
 *  - bridge driver-registry ClassFactory resolution WITHOUT starting anything (RD7 — LoopbackBridge),
 *  - the Predictive Studio deterministic legs NOT covered by predictive-studio.checks.ts (PS1–PS5):
 *    the ML Algorithms / Use Cases / Rankings guidance-matrix integrity (RD8) and the
 *    LifecycleGate's deterministic refusal paths — non-UUID injection refusal, the illegal Draft → Published
 *    jump, the unacknowledged leakage flag, and an archive without a reason (RD9),
 *  - live avatars (RD13): a tagged persona with a face on the session's vendor, bound to a tagged voiced agent, becomes the
 *    session's avatar request through the real session prep, on a run-scoped placeholder key (nothing is minted, no
 *    network), once that agent's own video setting (its TypeConfiguration) is on OR an authorized runtime override turns
 *    video on. With video off and no override it asks for none; picking an avatarId without turning video on hears why
 *    (`video-off`), whereas selecting an avatar-enabled voice with `enabled: true` resolves that avatar; on a phone call
 *    (even one in a room that could publish it) the prep asks for none and says why (`phone`), and in an app that shows
 *    no agent video it asks for none (`host`), both keeping the persona's voice; without that face, the prep asks for no
 *    avatar and says why (`no-binding`); its fixture rows are deleted afterwards,
 *  - realtime driver wiring (RD14): every Active realtime vendor row's DriverClass resolves to a BaseRealtimeModel in the
 *    ClassFactory, so a driver missing from the class-registration manifest is caught,
 *  - a bridged (server-held) realtime session's usage landing on its co-agent prompt run before
 *    finalize prices it, through the real wiring with a usage-only stand-in session that reports its last avatar
 *    seconds while closing; those seconds are stored and priced too (RD15),
 *  - avatar video pricing (RD16): a tagged co-agent-shaped prompt run on Gemini 3.8 Live × Vertex AI stores a minute of
 *    avatar usage through the real usage write and is finalized; its cost is the token row's line plus the video line
 *    priced from the model vendor's configuration, and both lines are written into its details; the run is deleted.
 *  - meeting avatars (RD17): the active LiveKit bridge provider lets an agent's bot publish video (its avatar rides
 *    `video-out`), and the native room module the bots join with answers the avatar probe (ffmpeg found or not, both
 *    reported) without opening anything.
 *  - the Modalities gate for avatars (RD18): through the real session prep on a run-scoped placeholder key, Gemini 3.8
 *    Live × Vertex AI asks for the face of a tagged voiced agent whose video setting is on (its Video/Output row and its
 *    endpoint allow it); a tagged model
 *    on the same driver and API name whose Video/Output row has IsSupported=false asks for none (`endpoint`); without
 *    that row, its endpoint alone decides and it asks again. Its fixture rows are deleted afterwards.
 *  - the recording ledger survives a stale session save (RD19, #6010): a session copy loaded before the terminal stamp,
 *    through an app-owned `MJ: AI Agent Sessions` class that extends the generated entity (so no server subclass runs),
 *    is saved as the close; the terminal's counts and status are still there afterwards.
 *  - soft-deleting a conversation leaves an attached agent session's ConversationID intact under true soft-delete,
 *    while deleting a parent AIAgentRun still cascades through spUpdateAIAgentRun to clear ParentRunID
 *    (RD20, #6010): the generated delete's cascade must match the update proc's parameters.
 *
 * Every fixture row is tagged '(mj-integration-test — safe to delete)' and deleted in the same
 * check's finally block, so the bundle needs no shared lifecycle.
 */
import { BaseEntity, DatabaseProviderBase, Metadata, ProviderType, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { FilterByUUIDs, MJGlobal, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseRealtimeModel, type AIAPIKey, type IRealtimeSession, type RealtimeUnitPrice, type RealtimeUsage } from '@memberjunction/ai';
import { AIEngineBase, ReadCostLines, ReadRealtimeUsageRecord, RoundCost, type RealtimeUsageRecord } from '@memberjunction/ai-engine-base';
import type { MJAIAgentEntityExtended, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import {
    BuildInteractiveSurfaceFraming,
    BuildRealtimeAgentFraming,
    BuildRealtimeAppControlGuidance,
    DESKTOP_CONTROL_NOTE_PROMPT_NAME,
    DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME,
    IDENTITY_FRAMING_PROMPT_NAME,
    INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME,
    REALTIME_AGENT_TYPE_NAME,
    RealtimeClientSessionService,
    ReadRealtimeVideoOutputRow,
    RealtimeModelShowsAvatar,
    RenderIdentityFramingFromMetadata,
    RenderInteractiveSurfaceFramingFromMetadata,
    ResolveDesktopControlNoteTemplate,
    ResolveRealtimePromptTemplate,
    SqlRealtimeRecordingLedger,
    type PrepareClientSessionInput,
    type RealtimeSessionParamsPrep,
    type RealtimeVideoConfig,
} from '@memberjunction/ai-agents';
import {
    MJAIAgentChannelSchema,
    MJAIAgentChannelEntity,
    MJAIAgentCoAgentEntity,
    MJAIAgentPersonaEntity,
    MJAIAgentRunEntity,
    MJAIAgentSessionEntity,
    MJAIAgentSessionBridgeEntity,
    MJAIBridgeProviderEntity,
    MJAIModelCostEntity,
    MJAIModelModalityEntity,
    MJAIModelPersonaEntity,
    MJAIModelVendorEntity,
    MJAIPersonaEntity,
    MJAIPersonaVendorEntity,
    MJAIPromptRunEntity,
    MJConversationEntity,
    MJInteractionEntity,
    MJInteractionEventEntity,
    MJMeetingEntity,
    MJMeetingParticipantEntity,
    MJMLAlgorithmUseCaseRankingEntity,
    MJMLModelEntity,
    MJMLModelPublishRecordEntity,
    MJMLOutputBindingEntity,
    MJMLTrainingPipelineEntity,
    MJMLTrainingRunEntity,
    MJUserEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { AIEngine } from '@memberjunction/aiengine';
import { BaseRealtimeBridge } from '@memberjunction/ai-bridge-base';
import { LoopbackBridge, LOOPBACK_BRIDGE_DRIVER_CLASS } from '@memberjunction/ai-bridge-server';
import { HandoffOfferRegistry, LiveKitAgentRoomCoordinator, LIVEKIT_BRIDGE_DRIVER_CLASS, RoomAuthorizationService, OFFER_UNAVAILABLE } from '@memberjunction/livekit-room-server';
import { InteractionLifecycleService } from '@memberjunction/telephony-adapters';
import { DetectSingleFeatureDominance, GateContexts, LifecycleGate, PublishRecordWriteAuthorisations, type GateContext, type PublishRequest } from '@memberjunction/predictive-studio';
import {
    EvaluationProtocol,
    GateRules,
    StatusWriteRules,
    TRAINING_RUN_RESULTS_SCHEMA,
    TrainingRunResultsParser,
    type Actor,
    type LeakageFlag,
    type OutputSemantics,
    type StoredGateRecord,
    type StoredTrainerResult,
    type TrainingRunResults,
    type TransitionRefusal,
} from '@memberjunction/predictive-studio-core';
import { Assert, AssertEqual, SkipCheck } from '@memberjunction/testing-integration';
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import { NamedCheck, type IntegrationCheckContext } from '@memberjunction/testing-integration';
import { DeepDeleteRunTrees } from './_it-live-agent-harness';

const TAG = '(mj-integration-test — safe to delete)';

/** Simple-typed first-row ID lookup (RunView never throws; empty ⇒ undefined). */
async function firstID(entity: string, user: UserInfo, extraFilter = ''): Promise<string | undefined> {
    const r = await new RunView().RunView<{ ID: string }>(
        { EntityName: entity, Fields: ['ID'], ExtraFilter: extraFilter, ResultType: 'simple', MaxRows: 1 }, user,
    );
    return r.Success ? r.Results?.[0]?.ID : undefined;
}

/** RD9's finished training run, as stored rows: the trainer's one leakage flag, on the fixture importance's dominant column. */
const RD9_LEAKAGE_FLAG: LeakageFlag = { kind: 'single-feature-auc', sourceColumn: 'leaky_feature', heldOutAuc: 0.97 };
/** RD9's dominance-flagged importance (the PR 3 importance shape the stored flag names). */
const RD9_IMPORTANCE = { leaky_feature: 0.95, honest_feature: 0.05 };
/** A fixture UUID: the stored trainer result names a run and an artifact file; the gate compares neither with a row. */
const RD9_FIXTURE_ID = '0D9A0D9A-0000-4000-8000-0000000000D9';

/** RD9's stored gate record: the finalist beats the dummy and the best simple member at margin 0, so it re-derives `model`. */
const RD9_GATE: StoredGateRecord = {
    evaluationProtocolId: RD9_FIXTURE_ID,
    margin: 0,
    primaryMetric: 'log-loss',
    holdoutRows: 1205,
    intervals: {
        modelName: 'xgb',
        modelVsDummy: { value: 0.068, lower: 0.05, upper: 0.085 },
        modelVsBestSimple: { value: 0.006, lower: 0.002, upper: 0.01 },
        memberVsDummy: { oneFeature: { value: 0.05, lower: 0.035, upper: 0.065 }, glm: { value: 0.065, lower: 0.048, upper: 0.082 } },
        memberScores: { oneFeature: 0.47, glm: 0.455 },
        deliveredMember: null,
    },
    guards: { taskKind: 'binary', holdoutClassCounts: { '0': 600, '1': 605 }, modelAucInterval: { level: 0.95, lower: 0.63, upper: 0.71 }, minMinorityClassRows: 20 },
    transcribed: { outcome: 'model', branch: 'a:beats-best-simple', shipped: 'xgb', shippedRole: 'model', note: null },
    decision: { outcome: 'model', branch: 'a:beats-best-simple', shipped: 'xgb', shippedRole: 'model', note: null },
    guardRefusal: null,
    reason: { code: 'model-beats-best-simple', text: 'The model beats the flat guess and the best simple baseline (glm) on log-loss.' },
    incumbentDiff: null,
    sliceCoverage: { missingSubgroups: [], missingPeriods: [], slicesWithoutInterval: 0 },
};

/** RD9's stored trainer result: the same comparisons as {@link RD9_GATE}, and the one leakage flag. */
const RD9_TRAINER: StoredTrainerResult = {
    status: 'completed', trainingRunId: RD9_FIXTURE_ID, computeSeconds: 12.5,
    codeVersion: { psGitSha: 'rd9', sidecarVersion: 'rd9-fixture', libraryVersions: { python: '3.11.15' }, threads: 1, seed: 0 },
    innerScores: [{ candidate: 'xgb', inner: { metric: 'log-loss', value: 0.45, interval: { level: 0.95, lower: 0.44, upper: 0.46 }, n: 3668 }, folds: 15, optimistic: true }],
    finalist: 'xgb',
    holdoutAccess: { accessedAt: '2026-11-12T00:00:00.000Z', count: 1, finalist: 'xgb' },
    holdout: { primary: { metric: 'log-loss', value: 0.452, interval: { level: 0.95, lower: 0.432, upper: 0.472 }, n: 1205 }, secondary: [{ metric: 'auc', value: 0.67, interval: { level: 0.95, lower: 0.63, upper: 0.71 }, n: 1205 }] },
    baselines: [
        { baseline: { kind: 'dummy', name: 'base-rate' }, role: 'dummy', holdout: { metric: 'log-loss', value: 0.52, interval: { level: 0.95, lower: 0.5, upper: 0.54 }, n: 1205 } },
        { baseline: { kind: 'one-feature', selection: 'best-single-feature-inner-cv' }, role: 'simple', holdout: { metric: 'log-loss', value: 0.47, interval: { level: 0.95, lower: 0.45, upper: 0.49 }, n: 1205 } },
        { baseline: { kind: 'glm', family: 'logistic', penalty: 'l2' }, role: 'simple', holdout: { metric: 'log-loss', value: 0.455, interval: { level: 0.95, lower: 0.435, upper: 0.475 }, n: 1205 } },
    ],
    comparisons: {
        modelVsDummy: { value: 0.068, ci: [0.05, 0.085], beats: true },
        oneFeatureVsDummy: { value: 0.05, ci: [0.035, 0.065], beats: true },
        glmVsDummy: { value: 0.065, ci: [0.048, 0.082], beats: true },
        'modelVs:glm': { value: 0.006, ci: [0.002, 0.01], beats: true },
        'modelVs:oneFeature': { value: 0.018, ci: [0.006, 0.03], beats: true },
    },
    gate: { outcome: 'model', branch: 'a:beats-best-simple', shipped: 'xgb', shippedRole: 'model', note: null },
    artifacts: [{ candidate: 'xgb', sha256: 'f'.repeat(64), featureSchemaHash: 'f'.repeat(64), classOrder: ['0', '1'], fileId: RD9_FIXTURE_ID }],
    incumbentDiff: null,
    calibration: { method: 'auto', intercept: 0.01, slope: 0.97, reliability: [] },
    slices: [],
    operatingPoint: null,
    cost: { computeSeconds: 12.5, tokens: 0, usd: 0, budget: { maxComputeSeconds: 3600, maxTokens: 0, maxCandidates: 10, hardStop: true }, stoppedByBudget: false },
    importance: [], leakageFlags: [RD9_LEAKAGE_FLAG], predictionIntervalCoverage: [], residualDiagnostics: null, forecast: null, innerSplitContrast: null,
};

/**
 * RD9's model's stored semantics: binary over the artifact's class order `['0', '1']` ({@link RD9_TRAINER}), adverse
 * class `'0'`. Evaluate parses it before the status write (an unparseable one is refused `not-servable`, D4-129) and
 * creates the model's four `MJ: ML Output Bindings` rows from it.
 */
const RD9_OUTPUT_SEMANTICS: OutputSemantics = { task: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 } };

/** RD9's fixture rows: a pipeline, a finished run storing {@link RD9_GATE} and {@link RD9_TRAINER}, and a Draft model naming it. */
class Rd9Fixture {
    /** The run's `ValidationResults`: the completed v2 envelope. */
    public static ValidationResults(): string {
        const envelope: TrainingRunResults = {
            schema: TRAINING_RUN_RESULTS_SCHEMA, status: 'completed',
            unitResolution: { rowsRead: 6025, censoredRowsExcluded: 0, labelKnownRowsExcluded: 0, emptyLabelRowsExcluded: 0, duplicateRowsRemoved: 0, resolvedRows: 6025, dataCutoff: '2026-01-01' },
            trainer: RD9_TRAINER, trainerRequest: null, carve: null, gate: RD9_GATE,
        };
        return JSON.stringify(envelope);
    }

    /** Saves the pipeline, the finished run, the Draft model naming the run, then the run's `ResultingModelID`; each save checked. */
    public static async Create(
        pipeline: MJMLTrainingPipelineEntity, run: MJMLTrainingRunEntity, model: MJMLModelEntity,
        a: { readonly AlgorithmID: string; readonly TargetEntityID: string; readonly ValidationResults: string }, user: UserInfo,
    ): Promise<void> {
        pipeline.NewRecord();
        pipeline.Name = `mj-integration-test rd9 pipeline ${TAG}`;
        pipeline.Status = 'Draft';
        pipeline.TargetEntityID = a.TargetEntityID;
        pipeline.TargetVariable = 'Renewed';
        pipeline.ProblemType = 'classification';
        pipeline.AlgorithmID = a.AlgorithmID;
        Assert(await pipeline.Save(), `rd9 pipeline save failed: ${pipeline.LatestResult?.CompleteMessage}`);
        run.NewRecord();
        run.PipelineID = pipeline.ID;
        run.AlgorithmID = a.AlgorithmID;
        run.Status = 'Completed';
        run.ValidationResults = a.ValidationResults;
        Assert(await run.Save(), `rd9 training run save failed: ${run.LatestResult?.CompleteMessage}`);
        model.NewRecord();
        model.PipelineID = pipeline.ID;
        model.TrainingRunID = run.ID;
        model.Version = 1;
        model.AlgorithmID = a.AlgorithmID;
        model.FeatureSchema = JSON.stringify([{ Name: 'leaky_feature', Kind: 'numeric' }]);
        model.FeatureImportance = JSON.stringify(RD9_IMPORTANCE);
        model.OutputSemantics = JSON.stringify(RD9_OUTPUT_SEMANTICS);
        model.TargetVariable = 'Renewed';
        model.ProblemType = 'classification';
        model.Status = 'Draft';
        Assert(await model.Save(), `rd9 model save failed: ${model.LatestResult?.CompleteMessage}`);
        run.ResultingModelID = model.ID;
        Assert(await run.Save(), `rd9 training run ResultingModelID save failed: ${run.LatestResult?.CompleteMessage}`);
    }

    /** The model's persisted status, read past the cache. */
    public static async Status(modelId: string, user: UserInfo): Promise<string> {
        const r = await new RunView().RunView<Pick<MJMLModelEntity, 'Status'>>(
            { EntityName: 'MJ: ML Models', ExtraFilter: `ID='${modelId}'`, Fields: ['Status'], ResultType: 'simple', BypassCache: true }, user,
        );
        Assert(r.Success, `rd9 model status read failed: ${r.ErrorMessage}`);
        return String(r.Results[0]?.Status);
    }

    /** The number of the model's `MJ: ML Output Bindings` rows, read past the cache. */
    public static async BindingCount(modelId: string, user: UserInfo): Promise<number> {
        const r = await new RunView().RunView<Pick<MJMLOutputBindingEntity, 'ID'>>(
            { EntityName: 'MJ: ML Output Bindings', ExtraFilter: `ModelID='${modelId}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, user,
        );
        Assert(r.Success, `rd9 output binding read failed: ${r.ErrorMessage}`);
        return r.Results.length;
    }

    /** The model's `publish` records, read past the cache. */
    public static async PublishCount(modelId: string, user: UserInfo): Promise<number> {
        const r = await new RunView().RunView<Pick<MJMLModelPublishRecordEntity, 'ID'>>(
            { EntityName: 'MJ: ML Model Publish Records', ExtraFilter: `ModelID='${modelId}' AND Kind='publish'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, user,
        );
        Assert(r.Success, `rd9 publish record read failed: ${r.ErrorMessage}`);
        return r.Results.length;
    }

    /**
     * Deletes, each Delete() checked (D4-62's order): the model's publish records (under the ledger guard's one-shot
     * delete authorisation), its output bindings (Evaluate creates
     * four; `FK_MLOutputBinding_Model` blocks the model's delete while they stand), the model after clearing the run's
     * ResultingModelID, the run, the pipeline.
     */
    public static async Delete(pipeline: MJMLTrainingPipelineEntity, run: MJMLTrainingRunEntity, model: MJMLModelEntity, user: UserInfo): Promise<void> {
        if (model.IsSaved) {
            const records = await new RunView().RunView<MJMLModelPublishRecordEntity>(
                { EntityName: 'MJ: ML Model Publish Records', ExtraFilter: `ModelID='${model.ID}'`, ResultType: 'entity_object', BypassCache: true }, user,
            );
            Assert(records.Success, `rd9 publish record read for cleanup failed: ${records.ErrorMessage}`);
            for (const record of records.Results) {
                // The ledger is append-only (D4-279): this server-transport fixture authorises the delete of each record
                // its own gate calls wrote, one-shot, in process — an API caller cannot.
                PublishRecordWriteAuthorisations.Instance.AuthoriseDelete(record);
                Assert(await record.Delete(), `rd9 publish record ${record.ID} delete failed: ${record.LatestResult?.CompleteMessage}`);
            }
            const bindings = await new RunView().RunView<MJMLOutputBindingEntity>(
                { EntityName: 'MJ: ML Output Bindings', ExtraFilter: `ModelID='${model.ID}'`, ResultType: 'entity_object', BypassCache: true }, user,
            );
            Assert(bindings.Success, `rd9 output binding read for cleanup failed: ${bindings.ErrorMessage}`);
            for (const binding of bindings.Results) {
                Assert(await binding.Delete(), `rd9 output binding ${binding.ID} delete failed: ${binding.LatestResult?.CompleteMessage}`);
            }
            if (run.IsSaved && run.ResultingModelID) {
                run.ResultingModelID = null;
                Assert(await run.Save(), `rd9 training run ResultingModelID clear failed: ${run.LatestResult?.CompleteMessage}`);
            }
            Assert(await model.Delete(), `rd9 model delete failed: ${model.LatestResult?.CompleteMessage}`);
        }
        if (run.IsSaved) Assert(await run.Delete(), `rd9 training run delete failed: ${run.LatestResult?.CompleteMessage}`);
        if (pipeline.IsSaved) Assert(await pipeline.Delete(), `rd9 pipeline delete failed: ${pipeline.LatestResult?.CompleteMessage}`);
    }
}

/**
 * RD9's lifecycle gate with its leakage step exposed. A Publish of RD9's hand-made model is refused `not-servable` at
 * its stored inputs — the fixture names no Training Snapshot, so no evidence can be rebuilt (D4-128) — before the
 * leakage check runs, so RD9 drives that check directly over the model's stored run. The end-to-end leakage refusal of
 * a Publish, over a fixture with every stored input, is pinned by the governance lane's D(ii) control
 * (`governance.adversarial.db.test.ts`).
 */
class Rd9Gate extends LifecycleGate {
    /** {@link LifecycleGate.CheckLeakageFlags} for `request` over the model's stored run. */
    public LeakageRefusal(model: MJMLModelEntity, request: PublishRequest, ctx: GateContext): Promise<TransitionRefusal | null> {
        return this.CheckLeakageFlags(model, request, ctx);
    }
}

/**
 * Whether server-side entity invariants (the *EntityServer subclasses) are active on this run's
 * Save path: always true over the wire (MJAPI enforces them resolver-side), and in-process only
 * when the bootstrap registered the server subclass on the ClassFactory.
 */
function serverInvariantsActive(providerType: string, entityName: string): boolean {
    if (providerType === ProviderType.Network) {
        return true;
    }
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseEntity, entityName);
    const sub: unknown = reg?.SubClass;
    return typeof sub === 'function' && /Server/.test((sub as { name: string }).name);
}

/** Create (but do not save) a tagged, valid agent-session fixture entity. */
async function buildSessionFixture(user: UserInfo): Promise<MJAIAgentSessionEntity | undefined> {
    const agentID = await firstID('MJ: AI Agents', user);
    if (!agentID) {
        return undefined;
    }
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const session = await md.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', user);
    session.NewRecord();
    session.AgentID = agentID;
    session.UserID = user.ID;
    session.Status = 'Active';
    session.LastActiveAt = new Date();
    session.Config_ = JSON.stringify({ tag: TAG, purpose: 'realtime-deterministic fixture' });
    return session;
}

/** Create (but do not save) a tagged, VALID bridge-provider fixture (Disabled so it is inert). */
async function buildProviderFixture(user: UserInfo): Promise<MJAIBridgeProviderEntity> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const provider = await md.GetEntityObject<MJAIBridgeProviderEntity>('MJ: AI Bridge Providers', user);
    provider.NewRecord();
    provider.Name = `mj-integration-test bridge provider ${Date.now()} ${TAG}`;
    provider.Description = TAG;
    provider.BridgeType = 'Meeting';
    provider.DriverClass = LOOPBACK_BRIDGE_DRIVER_CLASS;
    provider.Status = 'Disabled';
    provider.SupportedFeatures = JSON.stringify({ AudioIn: true, AudioOut: true });
    return provider;
}

// ── RD14: realtime drivers resolve ─────────────────────────────────────────────────────────────────────

/**
 * Realtime drivers whose package this process does not load, with why. `mj test` loads the LITE server class
 * manifest (`@memberjunction/server-bootstrap-lite`); MJAPI loads the full one. A driver listed here is checked by
 * nothing in this tier, so the list stays as short as the lite manifest allows.
 */
const RD14_NOT_IN_THIS_PROCESS: ReadonlyMap<string, string> = new Map([
    ['HuggingFaceRealtime', '@memberjunction/ai-huggingface is in the full server manifest (MJAPI), not the lite one'],
]);

// ── RD13: the avatar from the voiced agent's persona ───────────────────────────────────────────────

/** The run-scoped key RD13 hands the session prep: a placeholder, since nothing is minted. */
const RD13_PLACEHOLDER_KEY = 'mj-integration-test-placeholder-key';

/**
 * What RD13 needs: the deployment's metadata (nothing it creates), until {@link createAvatarFixture} puts the fixture's
 * voiced agent in `Target`.
 */
interface AvatarFixtureAnchors {
    CoAgent: MJAIAgentEntityExtended;
    /** The voiced agent: a deployment agent (read only, for its type), then the fixture's tagged agent of that type. */
    Target: MJAIAgentEntityExtended;
    Model: MJAIModelEntityExtended;
    VendorRow: MJAIModelVendorEntity;
    VideoModalityID: string;
    AudioModalityID: string;
}

/** The rows RD13 (and RD18) create, in creation order; deleted in reverse. */
interface AvatarFixture {
    /** The check that owns the fixture, for its messages. */
    Check: 'RD13' | 'RD18';
    Rows: BaseEntity[];
    /** The tagged voiced agent, once saved: its TypeConfiguration carries the video setting the check turns on and off. */
    VoicedAgent?: MJAIAgentEntityExtended;
    /** The tagged persona, once saved. */
    PersonaID?: string;
    /** The persona's face binding on the session's vendor, once saved; the no-binding leg removes it. */
    Face?: MJAIPersonaVendorEntity;
    AvatarID: string;
    Voice: string;
    PersonaName: string;
}

/** Whether a DriverClass resolves to a realtime driver in this process. */
function resolvesRealtimeDriver(driverClass: string): boolean {
    const sub: unknown = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeModel, driverClass)?.SubClass;
    return typeof sub === 'function' && (sub as { prototype: unknown }).prototype instanceof BaseRealtimeModel;
}

/** The Active realtime models, by name, each with its Active vendor rows that carry a DriverClass, highest priority first. */
function realtimeVendorRows(engine: AIEngineBase): Array<{ Model: MJAIModelEntityExtended; Rows: MJAIModelVendorEntity[] }> {
    const driverRows = engine.ModelVendors.filter((mv) => mv.Status === 'Active' && (mv.DriverClass ?? '').trim().length > 0);
    return engine.Models
        .filter((m) => m.IsActive && String(m.AIModelType ?? '').trim().toLowerCase() === 'realtime')
        .sort((a, b) => a.Name.localeCompare(b.Name))
        .map((model) => ({
            Model: model,
            Rows: FilterByUUIDs(driverRows, [model.ID], (mv) => mv.ModelID)
                .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0)),
        }));
}

/** A realtime model and the vendor row the session will run on: the first with a driver this process can create. */
function pickRealtimeVendor(engine: AIEngineBase): { Model: MJAIModelEntityExtended; VendorRow: MJAIModelVendorEntity } | undefined {
    for (const { Model, Rows } of realtimeVendorRows(engine)) {
        const row = Rows.find((r) => resolvesRealtimeDriver(r.DriverClass!));
        if (row?.VendorID) {
            return { Model, VendorRow: row };
        }
    }
    return undefined;
}

/** The anchors RD13 needs, or why the deployment cannot supply them. */
function findAvatarFixtureAnchors(engine: AIEngineBase): AvatarFixtureAnchors | string {
    return avatarAnchorsOn(engine, pickRealtimeVendor(engine), 'no Active realtime model with a vendor driver registered in this process');
}

/**
 * The avatar anchors on one model and vendor row: the first Active Realtime-type agent (the co-agent), the first Active
 * other agent without personas (the voiced agent), and the Video and Audio modalities; or why the deployment has none.
 */
function avatarAnchorsOn(
    engine: AIEngineBase,
    picked: { Model: MJAIModelEntityExtended; VendorRow: MJAIModelVendorEntity } | undefined,
    noModel: string,
): AvatarFixtureAnchors | string {
    const realtimeType = engine.AgentTypes.find((t) => t.Name.trim().toLowerCase() === 'realtime');
    const byName = (a: MJAIAgentEntityExtended, b: MJAIAgentEntityExtended): number => (a.Name ?? '').localeCompare(b.Name ?? '');
    const active = engine.Agents.filter((a) => a.Status === 'Active').sort(byName);
    const coAgent = realtimeType ? active.find((a) => UUIDsEqual(a.TypeID, realtimeType.ID)) : undefined;
    const agentsWithPersonas = new UUIDSet(engine.AgentPersonas.map((ap) => ap.AgentID));
    const target = active.find((a) => !UUIDsEqual(a.TypeID, realtimeType?.ID ?? '') && !agentsWithPersonas.Has(a.ID));
    const video = engine.GetModalityByName('Video');
    const audio = engine.GetModalityByName('Audio');
    if (!coAgent || !target || !picked || !video || !audio) {
        return !coAgent ? 'no Active agent of the Realtime type (the co-agent)'
            : !target ? 'no Active non-realtime agent without personas to voice'
            : !picked ? noModel
            : "no 'Video' or 'Audio' row in MJ: AI Modalities";
    }
    return { CoAgent: coAgent, Target: target, Model: picked.Model, VendorRow: picked.VendorRow, VideoModalityID: video.ID, AudioModalityID: audio.ID };
}

/** Saves one fixture row, recording it for cleanup first so a half-built fixture is still removed. */
async function saveFixtureRow(fixture: AvatarFixture, row: BaseEntity, what: string): Promise<void> {
    Assert(await row.Save(), `${fixture.Check}: the fixture ${what} did not save: ${row.LatestResult?.CompleteMessage}`);
    fixture.Rows.push(row);
}

/** A persona binding on the session's vendor: its voice (Audio) or its face (Video). */
async function personaBinding(md: Metadata, ctx: { User: UserInfo }, personaID: string, anchors: AvatarFixtureAnchors, modalityID: string, apiName: string): Promise<MJAIPersonaVendorEntity> {
    const binding = await md.GetEntityObject<MJAIPersonaVendorEntity>('MJ: AI Persona Vendors', ctx.User);
    binding.NewRecord();
    binding.PersonaID = personaID;
    binding.VendorID = anchors.VendorRow.VendorID!;
    binding.ModalityID = modalityID;
    binding.APIName = apiName;
    binding.Status = 'Active';
    binding.Priority = 0;
    if (modalityID === anchors.VideoModalityID) {
        binding.VendorSettingsObject = { Avatar: { Kind: 'preset' } };
    }
    return binding;
}

/** The voiced agent's own video setting, as a deployment turns it on: `realtime.video.enabled` in its TypeConfiguration. */
function videoTypeConfiguration(enabled: boolean): string {
    return JSON.stringify({ realtime: { video: { enabled } } });
}

/**
 * Saves the tagged voiced agent: the deployment voiced agent's type (that agent is never changed), Active, with its
 * video setting as given. The check owns it, so it can turn the setting on and off as a deployment would.
 */
async function createVoicedAgent(md: Metadata, ctx: { User: UserInfo }, deployment: AvatarFixtureAnchors, fixture: AvatarFixture, videoEnabled: boolean): Promise<MJAIAgentEntityExtended> {
    const agent = await md.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', ctx.User);
    agent.NewRecord();
    agent.Name = fixture.PersonaName.replace('-persona-', '-agent-');
    agent.Description = TAG;
    agent.TypeID = deployment.Target.TypeID;
    agent.Status = 'Active';
    agent.TypeConfiguration = videoTypeConfiguration(videoEnabled);
    await saveFixtureRow(fixture, agent, 'voiced agent');
    fixture.VoicedAgent = agent;
    return agent;
}

/** Turns the tagged voiced agent's own video setting on or off, and has the engine read it now. */
async function setVoicedAgentVideo(ctx: IntegrationCheckContext, fixture: AvatarFixture, enabled: boolean): Promise<void> {
    const agent = fixture.VoicedAgent!;
    agent.TypeConfiguration = videoTypeConfiguration(enabled);
    Assert(await agent.Save(), `${fixture.Check}: the voiced agent's video setting did not save: ${agent.LatestResult?.CompleteMessage}`);
    await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
}

/**
 * Creates the tagged voiced agent (its video setting as given), the tagged persona, its voice and face on the session's
 * vendor, its model persona row, and the voiced agent's persona row. Returns the anchors with that agent as `Target`.
 */
async function createAvatarFixture(ctx: { User: UserInfo }, deployment: AvatarFixtureAnchors, fixture: AvatarFixture, videoEnabled: boolean): Promise<AvatarFixtureAnchors> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const anchors: AvatarFixtureAnchors = { ...deployment, Target: await createVoicedAgent(md, ctx, deployment, fixture, videoEnabled) };
    const persona = await md.GetEntityObject<MJAIPersonaEntity>('MJ: AI Personas', ctx.User);
    persona.NewRecord();
    persona.Name = fixture.PersonaName;
    persona.Description = TAG;
    persona.Source = 'Custom';
    persona.IsActive = true;
    await saveFixtureRow(fixture, persona, 'persona');
    fixture.PersonaID = persona.ID;
    await saveFixtureRow(fixture, await personaBinding(md, ctx, persona.ID, anchors, anchors.AudioModalityID, fixture.Voice), 'voice binding');
    const face = await personaBinding(md, ctx, persona.ID, anchors, anchors.VideoModalityID, fixture.AvatarID);
    await saveFixtureRow(fixture, face, 'face binding');
    fixture.Face = face;
    await saveFixtureRow(fixture, await modelPersonaRow(md, ctx, anchors.Model.ID, persona.ID), 'model persona row');
    const agentPersona = await md.GetEntityObject<MJAIAgentPersonaEntity>('MJ: AI Agent Personas', ctx.User);
    agentPersona.NewRecord();
    agentPersona.AgentID = anchors.Target.ID;
    agentPersona.PersonaID = persona.ID;
    agentPersona.IsDefault = true;
    agentPersona.IsAllowed = true;
    agentPersona.Sequence = 1;
    await saveFixtureRow(fixture, agentPersona, 'agent persona row');
    return anchors;
}

/** A model persona row: the persona is one of the model's personas (unsaved). */
async function modelPersonaRow(md: Metadata, ctx: { User: UserInfo }, modelID: string, personaID: string): Promise<MJAIModelPersonaEntity> {
    const modelPersona = await md.GetEntityObject<MJAIModelPersonaEntity>('MJ: AI Model Personas', ctx.User);
    modelPersona.NewRecord();
    modelPersona.ModelID = modelID;
    modelPersona.PersonaID = personaID;
    modelPersona.Sequence = 9999;
    modelPersona.IsSupported = true;
    return modelPersona;
}

/** Deletes the fixture rows, newest first (FK-safe); never throws. */
async function deleteAvatarFixture(fixture: AvatarFixture): Promise<void> {
    for (const row of [...fixture.Rows].reverse()) {
        await row.Delete().catch(() => undefined);
    }
}

/**
 * The prep input: the voiced agent and its co-agent, the picked model, and a run-scoped key for its driver only. The
 * video setting is the voiced agent's own; `override` is the call's runtime override of it, when the leg sends one.
 */
function avatarPrepInput(anchors: AvatarFixtureAnchors, override?: RealtimeVideoConfig): PrepareClientSessionInput {
    const runKey: AIAPIKey = { driverClass: anchors.VendorRow.DriverClass!, apiKey: RD13_PLACEHOLDER_KEY };
    return {
        CoAgentID: anchors.CoAgent.ID,
        TargetAgentID: anchors.Target.ID,
        AgentSessionID: crypto.randomUUID(),
        PreferredModelID: anchors.Model.ID,
        APIKeys: [runKey],
        CredentialScope: 'RuntimeOnly',
        ConfigOverridesJson: override ? JSON.stringify({ realtime: { video: override } }) : undefined,
    };
}

/** Asserts the prep chose the picked model and vendor row on the run's key, and asked for the fixture's avatar and voice. */
function assertAvatarResolved(prep: RealtimeSessionParamsPrep, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): void {
    Assert(prep.Success, `RD13: the session prep failed: ${prep.ErrorMessage}`);
    Assert(UUIDsEqual(prep.Resolution?.ModelID ?? '', anchors.Model.ID), 'RD13: the prep must run the requested model');
    Assert(UUIDsEqual(prep.Resolution?.ModelVendorID ?? '', anchors.VendorRow.ID), 'RD13: the prep must run on the vendor row the run key covers');
    AssertEqual(prep.Resolution?.DriverClass, anchors.VendorRow.DriverClass, 'RD13: the driver is the run key\'s driver');
    const avatar = prep.SessionParams?.Avatar;
    Assert(!!avatar, 'RD13: the session must ask for an avatar: the voiced agent\'s persona has a face on this vendor');
    AssertEqual(avatar!.AvatarID, fixture.AvatarID, 'RD13: the avatar is the face binding\'s APIName');
    AssertEqual(avatar!.PersonaName, fixture.PersonaName, 'RD13: the avatar names its persona');
    AssertEqual(avatar!.Source, 'persona', 'RD13: the avatar came from the voiced agent\'s persona');
    AssertEqual(avatar!.Kind, 'preset', 'RD13: the binding\'s avatar settings reach the request');
    AssertEqual(prep.SessionParams?.Config?.['voice'], fixture.Voice, 'RD13: the face\'s persona supplies the session\'s voice');
}

/**
 * RD13's phone leg: the same voiced agent on a phone call that reaches a room able to publish the avatar (a SIP call)
 * asks the driver for no avatar, says why (`phone`), and keeps the face's persona's voice.
 */
async function assertPhoneCallAsksForNone(ctx: IntegrationCheckContext, service: RealtimeClientSessionService, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<void> {
    const input: PrepareClientSessionInput = { ...avatarPrepInput(anchors), ServerSide: true, PhoneCall: true, AvatarDelivery: 'room' };
    const prep = await service.PrepareRealtimeSessionParams(input, ctx.User, ctx.Provider);
    Assert(prep.Success, `RD13: the phone-call prep failed: ${prep.ErrorMessage}`);
    AssertEqual(prep.SessionParams?.Avatar, undefined, 'RD13: a phone call asks the driver for no avatar: the caller sees no video');
    AssertEqual(prep.AvatarResolution?.Reason, 'phone', 'RD13: the prep says why: a phone call');
    AssertEqual(prep.SessionParams?.Config?.['voice'], fixture.Voice, "RD13: a phone call keeps the face's persona's voice");
}

/**
 * RD13's app leg: the same voiced agent in a browser app that shows no agent video (`ShowsAgentVideo: false`, the
 * embeddable widget or the mobile app) asks the driver for no avatar, says why (`host`), and keeps the voice.
 */
async function assertNoAgentVideoAsksForNone(ctx: IntegrationCheckContext, service: RealtimeClientSessionService, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<void> {
    const input: PrepareClientSessionInput = { ...avatarPrepInput(anchors), ShowsAgentVideo: false };
    const prep = await service.PrepareRealtimeSessionParams(input, ctx.User, ctx.Provider);
    Assert(prep.Success, `RD13: the prep for an app without agent video failed: ${prep.ErrorMessage}`);
    AssertEqual(prep.SessionParams?.Avatar, undefined, 'RD13: an app that shows no agent video asks the driver for no avatar');
    AssertEqual(prep.AvatarResolution?.Reason, 'host', 'RD13: the prep says why: the app shows no agent video');
    AssertEqual(prep.SessionParams?.Config?.['voice'], fixture.Voice, "RD13: an app without agent video keeps the face's persona's voice");
}

/**
 * RD13's video-off and runtime-override legs, with the voiced agent's own video setting off and its face on the
 * vendor: a bare call asks for no avatar (`Reason: undefined`), an `avatarId`-only override without `enabled: true` still
 * asks for no avatar and reports `video-off`, while an authorized override with `enabled: true` enables video (resolving
 * the persona's face, or the explicit picked `avatarId`).
 */
async function assertAgentVideoOffAsksForNone(ctx: IntegrationCheckContext, service: RealtimeClientSessionService, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<void> {
    const off = await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors), ctx.User, ctx.Provider);
    Assert(off.Success, `RD13: the prep with the agent's video setting off failed: ${off.ErrorMessage}`);
    AssertEqual(off.SessionParams?.Avatar, undefined, "RD13: with the agent's video setting off, the session asks for no avatar");
    AssertEqual(off.AvatarResolution?.Reason, undefined, "RD13: with the agent's video setting off and no pick, there is no reason to give");

    const pickedWithoutVideo = await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors, { avatarId: fixture.AvatarID }), ctx.User, ctx.Provider);
    Assert(pickedWithoutVideo.Success, `RD13: the prep with a picked avatar and video off failed: ${pickedWithoutVideo.ErrorMessage}`);
    Assert(pickedWithoutVideo.EffectiveConfig?.realtime?.video?.enabled !== true, 'RD13: an avatarId-only override without enabled:true keeps video off');
    AssertEqual(pickedWithoutVideo.SessionParams?.Avatar, undefined, "RD13: a picked avatar without enabled:true when the agent's video setting is off asks for no avatar");
    AssertEqual(pickedWithoutVideo.AvatarResolution?.Reason, 'video-off', "RD13: the prep says why: the call picked an avatar while video is off");

    const overridden = await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors, { enabled: true }), ctx.User, ctx.Provider);
    Assert(overridden.Success, `RD13: the prep with the override turning video on failed: ${overridden.ErrorMessage}`);
    AssertEqual(overridden.EffectiveConfig?.realtime?.video?.enabled, true, "RD13: an authorized runtime override with enabled:true enables video");
    assertAvatarResolved(overridden, anchors, fixture);

    const pickedWithVideo = await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors, { enabled: true, avatarId: fixture.AvatarID }), ctx.User, ctx.Provider);
    Assert(pickedWithVideo.Success, `RD13: the prep with an avatar-enabled voice pick failed: ${pickedWithVideo.ErrorMessage}`);
    AssertEqual(pickedWithVideo.EffectiveConfig?.realtime?.video?.enabled, true, 'RD13: selecting an avatar-enabled voice enables video via runtime override');
    AssertEqual(pickedWithVideo.SessionParams?.Avatar?.AvatarID, fixture.AvatarID, 'RD13: the resolved avatar matches the picked avatarId');
}

// ── RD18: the Modalities gate for avatars ──────────────────────────────────────────────────────────

/** The driver and API name that render avatars: Gemini 3.8 Live on Gemini Enterprise (Vertex AI). */
const RD18_AVATAR_DRIVER = 'GeminiEnterpriseRealtime';
const RD18_AVATAR_API_NAME = 'gemini-3.8-live';

/** The tagged model RD18 adds beside Gemini 3.8 Live: the same driver and API name, and its own Video/Output row. */
interface GatedModelFixture {
    Model: MJAIModelEntityExtended;
    VendorRow: MJAIModelVendorEntity;
    VideoOutput: MJAIModelModalityEntity;
}

/** Gemini 3.8 Live × Vertex AI: an Active realtime model's Active vendor row on the avatar driver and API name, its driver registered here. */
function pickAvatarVendor(engine: AIEngineBase): { Model: MJAIModelEntityExtended; VendorRow: MJAIModelVendorEntity } | undefined {
    for (const { Model, Rows } of realtimeVendorRows(engine)) {
        const row = Rows.find((r) => r.DriverClass!.trim() === RD18_AVATAR_DRIVER && (r.APIName ?? '').trim().toLowerCase() === RD18_AVATAR_API_NAME);
        if (row?.VendorID && resolvesRealtimeDriver(row.DriverClass!)) {
            return { Model, VendorRow: row };
        }
    }
    return undefined;
}

/** The anchors RD18 needs, or why the deployment cannot supply them. */
function findModalitiesGateAnchors(engine: AIEngineBase): AvatarFixtureAnchors | string {
    return avatarAnchorsOn(engine, pickAvatarVendor(engine),
        `no Active realtime model with an Active '${RD18_AVATAR_DRIVER}' vendor row for '${RD18_AVATAR_API_NAME}' whose driver is registered in this process`);
}

/**
 * The tagged model's name: `rd18-`, a five-character run id, and the fixture tag; 49 characters, since `MJ: AI Models.Name`
 * is nvarchar(50) and the persona's longer stamp doesn't fit there. The tag is also in its Description.
 */
function gatedModelName(): string {
    const runID = Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0');
    return `rd18-${runID} ${TAG}`;
}

/** Saves the tagged model and its vendor row on the same vendor, driver and API name as the anchor's row. */
async function createGatedModel(md: Metadata, ctx: { User: UserInfo }, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<{ Model: MJAIModelEntityExtended; VendorRow: MJAIModelVendorEntity }> {
    const model = await md.GetEntityObject<MJAIModelEntityExtended>('MJ: AI Models', ctx.User);
    model.NewRecord();
    model.Name = gatedModelName();
    model.Description = TAG;
    model.AIModelTypeID = anchors.Model.AIModelTypeID;
    model.IsActive = true;
    model.PowerRank = 0;
    await saveFixtureRow(fixture, model, 'model');
    const vendorRow = await md.GetEntityObject<MJAIModelVendorEntity>('MJ: AI Model Vendors', ctx.User);
    vendorRow.NewRecord();
    vendorRow.ModelID = model.ID;
    vendorRow.VendorID = anchors.VendorRow.VendorID;
    vendorRow.TypeID = anchors.VendorRow.TypeID;
    vendorRow.DriverClass = anchors.VendorRow.DriverClass;
    vendorRow.APIName = anchors.VendorRow.APIName;
    vendorRow.Priority = 0;
    vendorRow.Status = 'Active';
    await saveFixtureRow(fixture, vendorRow, 'model vendor row');
    return { Model: model, VendorRow: vendorRow };
}

/** Creates the tagged model, a Video/Output row on it with IsSupported=false, and the fixture persona as one of its personas. */
async function createVideoOffModel(ctx: { User: UserInfo }, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<GatedModelFixture> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const { Model, VendorRow } = await createGatedModel(md, ctx, anchors, fixture);
    const videoOutput = await md.GetEntityObject<MJAIModelModalityEntity>('MJ: AI Model Modalities', ctx.User);
    videoOutput.NewRecord();
    videoOutput.ModelID = Model.ID;
    videoOutput.ModalityID = anchors.VideoModalityID;
    videoOutput.Direction = 'Output';
    videoOutput.IsSupported = false;
    videoOutput.Comments = TAG;
    await saveFixtureRow(fixture, videoOutput, 'Video/Output row');
    await saveFixtureRow(fixture, await modelPersonaRow(md, ctx, Model.ID, fixture.PersonaID!), 'model persona row on the tagged model');
    return { Model, VendorRow, VideoOutput: videoOutput };
}

/** The anchors with the tagged model and its vendor row in place of Gemini 3.8 Live's. */
function onGatedModel(anchors: AvatarFixtureAnchors, gated: GatedModelFixture): AvatarFixtureAnchors {
    return { ...anchors, Model: gated.Model, VendorRow: gated.VendorRow };
}

/** RD18's first leg: Gemini 3.8 Live × Vertex AI, whose Video/Output row and endpoint both allow an avatar, asks for the face. */
function assertGateOpen(prep: RealtimeSessionParamsPrep, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): void {
    Assert(prep.Success, `RD18: the prep on ${anchors.Model.Name} failed: ${prep.ErrorMessage}`);
    const resolution = prep.Resolution!;
    Assert(UUIDsEqual(resolution.ModelVendorID ?? '', anchors.VendorRow.ID), 'RD18: the prep must run on the Vertex AI row the run key covers');
    AssertEqual(ReadRealtimeVideoOutputRow(anchors.Model.ID, AIEngineBase.Instance), 'supported', `RD18: ${anchors.Model.Name}'s Video/Output row allows video`);
    Assert(RealtimeModelShowsAvatar(resolution, AIEngineBase.Instance), `RD18: ${anchors.Model.Name}'s row and its endpoint allow an avatar`);
    AssertEqual(prep.SessionParams?.Avatar?.AvatarID, fixture.AvatarID, "RD18: the session asks for the voiced agent's face");
    AssertEqual(prep.AvatarResolution?.Reason, undefined, 'RD18: with the gate open and a face, there is no reason to give');
}

/** RD18's second leg: the tagged model, on the same endpoint, whose Video/Output row has IsSupported=false, asks for none. */
function assertGateClosedByRow(prep: RealtimeSessionParamsPrep, gated: GatedModelFixture): void {
    Assert(prep.Success, `RD18: the prep on the tagged model failed: ${prep.ErrorMessage}`);
    const resolution = prep.Resolution!;
    Assert(UUIDsEqual(resolution.ModelVendorID ?? '', gated.VendorRow.ID), "RD18: the prep must run the tagged model on its own vendor row");
    Assert(resolution.Model.SupportsAvatarOutput(resolution.APIName), `RD18: the endpoint alone renders avatars for '${resolution.APIName}' on ${resolution.DriverClass}`);
    AssertEqual(ReadRealtimeVideoOutputRow(gated.Model.ID, AIEngineBase.Instance), 'unsupported', "RD18: the tagged model's Video/Output row turns video off");
    Assert(!RealtimeModelShowsAvatar(resolution, AIEngineBase.Instance), 'RD18: the row turns the avatar off whatever the endpoint renders');
    AssertEqual(prep.SessionParams?.Avatar, undefined, 'RD18: the session asks for no avatar');
    AssertEqual(prep.AvatarResolution?.Reason, 'endpoint', 'RD18: the prep says why: this voice model shows no avatar (endpoint)');
}

/** RD18's third leg: with the tagged model's row deleted, its endpoint alone decides, and the session asks for the face again. */
async function assertNoRowLeavesItToTheEndpoint(ctx: IntegrationCheckContext, service: RealtimeClientSessionService, anchors: AvatarFixtureAnchors, fixture: AvatarFixture, gated: GatedModelFixture): Promise<void> {
    Assert(await gated.VideoOutput.Delete(), `RD18: the fixture Video/Output row did not delete: ${gated.VideoOutput.LatestResult?.CompleteMessage}`);
    fixture.Rows.splice(fixture.Rows.indexOf(gated.VideoOutput), 1);
    await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
    const prep = await service.PrepareRealtimeSessionParams(avatarPrepInput(onGatedModel(anchors, gated)), ctx.User, ctx.Provider);
    Assert(prep.Success, `RD18: the prep on the tagged model without its row failed: ${prep.ErrorMessage}`);
    AssertEqual(ReadRealtimeVideoOutputRow(gated.Model.ID, AIEngineBase.Instance), 'unstated', 'RD18: the tagged model has no Video/Output row now');
    AssertEqual(prep.SessionParams?.Avatar?.AvatarID, fixture.AvatarID, 'RD18: with no row, the endpoint decides, and the session asks for the face');
}

/** A model-vendor row's avatar video price, with the unit it prices in. */
interface AvatarVideoPrice {
    Price: number;
    Unit: NonNullable<RealtimeUnitPrice['Unit']>;
}

// ── RD16: avatar video priced at finalize ──────────────────────────────────────────────────────────

/** One speaking minute on Gemini 3.8 Live: Google counts the avatar's 60 s of video as 371,520 of the 373,520 output tokens. */
const RD16_USAGE: RealtimeUsageRecord = {
    Input: { TextTokens: 7900, AudioTokens: 2100 },
    Output: { AudioTokens: 2000, VideoTokens: 371520, VideoSeconds: 60 },
};
const RD16_INPUT_TOKENS = 10000;
const RD16_OUTPUT_TOKENS = 373520;

/** What RD16 prices with: the Vertex AI rows for Gemini 3.8 Live, and a prompt to hang the run on. */
interface AvatarPricingAnchors {
    ModelID: string;
    VendorID: string;
    PromptID: string;
    CostRow: MJAIModelCostEntity;
    /** The model vendor's avatar video price, per minute or per 1M tokens, from its resolved configuration. */
    VideoPrice: AvatarVideoPrice;
}

/** The anchors RD16 needs, or why the deployment cannot supply them. */
async function findAvatarPricingAnchors(engine: AIEngineBase, user: UserInfo): Promise<AvatarPricingAnchors | string> {
    const model = engine.Models.find((m) => m.Name.trim().toLowerCase() === 'gemini 3.8 live');
    const vendor = engine.Vendors.find((v) => v.Name.trim().toLowerCase() === 'vertex ai');
    if (!model || !vendor) {
        return !model ? "no 'Gemini 3.8 Live' model" : "no 'Vertex AI' vendor";
    }
    const row = engine.ModelVendors.find((mv) => UUIDsEqual(mv.ModelID, model.ID) && UUIDsEqual(mv.VendorID, vendor.ID) && engine.IsInferenceProvider(mv));
    const price = row ? avatarVideoPrice(row) : undefined;
    const costRow = engine.GetActiveModelCost(model.ID, vendor.ID, 'Realtime', 'Tokens');
    const promptID = await firstID('MJ: AI Prompts', user);
    if (!price || !costRow || !promptID) {
        return !price ? 'the Vertex AI model-vendor row has no Realtime.Pricing.AvatarVideoOutput price'
            : !costRow ? 'no Active Realtime token cost row for Gemini 3.8 Live on Vertex AI'
            : 'no AI prompt to hang the prompt run on';
    }
    return { ModelID: model.ID, VendorID: vendor.ID, PromptID: promptID, CostRow: costRow, VideoPrice: price };
}

/** A tagged, Running prompt run shaped like a realtime co-agent's, started two minutes ago (the stored video is capped at the elapsed time + 30 s). */
async function createAvatarPricingRun(anchors: AvatarPricingAnchors, user: UserInfo): Promise<MJAIPromptRunEntity> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const run = await md.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', user);
    run.NewRecord();
    run.PromptID = anchors.PromptID;
    run.ModelID = anchors.ModelID;
    run.VendorID = anchors.VendorID;
    run.RunAt = new Date(Date.now() - 120_000);
    run.RunType = 'Single';
    run.Status = 'Running';
    run.Messages = JSON.stringify([{ role: 'system', content: TAG }]);
    Assert(await run.Save(), `RD16: the fixture prompt run did not save: ${run.LatestResult?.CompleteMessage}`);
    return run;
}

/**
 * The cost RD16 expects from the rows it priced with: the token row over 10,000 in and 2,000 out, plus the video: 60 s
 * at a per-minute price, or 371,520 video tokens at a per-token price.
 */
function expectedAvatarRunCost(anchors: AvatarPricingAnchors, engine: AIEngineBase): { Tokens: number; Video: number } {
    const divisor = engine.GetPriceCalculator(anchors.CostRow)?.UnitsPerBillingUnit ?? 1_000_000;
    const videoTokens = RD16_USAGE.Output?.VideoTokens ?? 0;
    const tokens = (RD16_INPUT_TOKENS * Number(anchors.CostRow.InputPricePerUnit) + (RD16_OUTPUT_TOKENS - videoTokens) * Number(anchors.CostRow.OutputPricePerUnit)) / divisor;
    return { Tokens: RoundCost(tokens), Video: expectedVideoLine(anchors.VideoPrice, RD16_USAGE.Output?.VideoSeconds ?? 0, videoTokens)[2] };
}

/** Asserts the finalized run: its cost is the two lines, both written beside the stored usage, and the token total is Google's. */
function assertAvatarRunPriced(run: MJAIPromptRunEntity, anchors: AvatarPricingAnchors, expected: { Tokens: number; Video: number }): void {
    AssertEqual(run.Status, 'Completed', 'RD16: the finalized prompt run is Completed');
    Assert(Math.abs(Number(run.Cost) - (expected.Tokens + expected.Video)) < 1e-8, `RD16: Cost should be ${expected.Tokens} + ${expected.Video}, was ${run.Cost}`);
    Assert(Math.abs(Number(run.TotalCost) - Number(run.Cost)) < 1e-8, `RD16: TotalCost should include the video line, was ${run.TotalCost}`);
    AssertEqual(run.CostCurrency, anchors.CostRow.Currency, "RD16: the cost is in the token row's currency");
    AssertEqual(run.TokensCompletion, RD16_OUTPUT_TOKENS, "RD16: TokensCompletion keeps Google's total, video tokens included");
    const lines = ReadCostLines(run.ModelSpecificResponseDetails);
    AssertEqual(lines.length, 2, 'RD16: CostLines holds the token line and the video line');
    const [tokenLine, videoLine] = lines;
    Assert(tokenLine.Modality === null && UUIDsEqual(tokenLine.CostRowID ?? '', anchors.CostRow.ID), 'RD16: the first line is the token cost row');
    AssertEqual(JSON.stringify([tokenLine.Input, tokenLine.Output, tokenLine.Cost]), JSON.stringify([RD16_INPUT_TOKENS, 2000, expected.Tokens]), "RD16: the token line prices the output without the video's tokens");
    AssertEqual(
        JSON.stringify([videoLine.Modality, videoLine.Measure, videoLine.Output, videoLine.Cost]),
        JSON.stringify(['Video', ...expectedVideoLine(anchors.VideoPrice, RD16_USAGE.Output?.VideoSeconds ?? 0, RD16_USAGE.Output?.VideoTokens ?? 0)]),
        `RD16: the video line prices the video at the row's ${anchors.VideoPrice.Unit} price`,
    );
    AssertEqual(ReadRealtimeUsageRecord(run.ModelSpecificResponseDetails)?.Output?.VideoSeconds, 60, 'RD16: the usage record stays beside the lines');
}

/** Whether the co-agent has a face on the session's vendor: it would then answer for a voiced agent without one. */
function coAgentHasFace(engine: AIEngineBase, anchors: AvatarFixtureAnchors): boolean {
    const faces = engine.GetModelPersonas(anchors.Model.ID, 'Video', anchors.VendorRow.VendorID!);
    const facePersonaIds = new UUIDSet(faces.map((f) => f.Persona.ID));
    return engine.GetAgentPersonas(anchors.CoAgent.ID).some((ap) => facePersonaIds.Has(ap.Persona.ID));
}

/**
 * RD13's no-binding leg: the voiced agent's persona loses its face on the vendor (its voice stays), and the prep asks for
 * no avatar and says why. Skipped, loudly, when the co-agent has a face on the vendor, since that face would answer.
 */
async function assertNoBindingReason(ctx: IntegrationCheckContext, service: RealtimeClientSessionService, anchors: AvatarFixtureAnchors, fixture: AvatarFixture): Promise<void> {
    if (coAgentHasFace(AIEngineBase.Instance, anchors)) {
        console.warn(`  ⚠ realtime-deterministic.RD13 no-binding leg SKIPPED — the co-agent '${anchors.CoAgent.Name}' has a face on this vendor, which would answer for the voiced agent`);
        return;
    }
    const face = fixture.Face!;
    Assert(await face.Delete(), `RD13: the fixture face binding did not delete: ${face.LatestResult?.CompleteMessage}`);
    fixture.Rows.splice(fixture.Rows.indexOf(face), 1);
    await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
    const prep = await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors), ctx.User, ctx.Provider);
    Assert(prep.Success, `RD13: the prep without a face failed: ${prep.ErrorMessage}`);
    AssertEqual(prep.SessionParams?.Avatar, undefined, 'RD13: a voiced agent without a face on this vendor asks for no avatar');
    AssertEqual(prep.AvatarResolution?.Reason, 'no-binding', 'RD13: the prep says why: the persona has no face on this vendor');
}

// ── RD15: a bridged session's usage ─────────────────────────────────────────

/** RD15 opens no model session: the wiring reads only the resolution's ids. */
class UnopenedRealtimeModel extends BaseRealtimeModel {
    public async StartSession(): Promise<IRealtimeSession> {
        throw new Error('RD15 opens no realtime model session.');
    }
}

/**
 * A model session that only reports usage: RD15's stand-in for a provider socket (no network, no media). Like a Gemini
 * avatar session, it reports the avatar seconds it has not reported yet while it closes.
 */
class UsageReportingSession implements IRealtimeSession {
    private usageHandler?: (usage: RealtimeUsage) => void;
    public SendInput(): void { /* no media */ }
    public async RegisterTools(): Promise<void> { /* no tools */ }
    public OnOutput(): void { /* no audio out */ }
    public OnTranscript(): void { /* no transcript */ }
    public OnToolCall(): void { /* no tool calls */ }
    public async SendToolResult(): Promise<void> { /* no tool calls */ }
    public OnInterruption(): void { /* no barge-in */ }
    public OnError(): void { /* no errors */ }
    public OnUsage(handler: (usage: RealtimeUsage) => void): void {
        this.usageHandler = handler;
    }
    /** No socket to close; the last report comes while closing. */
    public async Close(): Promise<void> {
        this.Report(RD15_CLOSE);
    }
    /** Reports usage as a driver does after a turn. */
    public Report(usage: RealtimeUsage): void {
        this.usageHandler?.(usage);
    }
}

/** The session service without the run watchdog: RD15 finalizes its own run, and must not start process-wide timers. */
class UsageCheckSessionService extends RealtimeClientSessionService {
    public override KeepCoAgentRunAlive(): void { /* RD15 finalizes its own run */ }
}

/** What RD15 wires a bridged session against. */
interface BridgedUsageFixture {
    CoAgent: MJAIAgentEntityExtended;
    ModelID: string;
    VendorID: string;
    /** Whether the model and vendor have an active Tokens price, so finalize must give the run a cost. */
    Priced: boolean;
    /**
     * The model vendor's avatar video price (`Realtime.Pricing.AvatarVideoOutput`), when the pair has one: finalize must
     * then price the stored video seconds (per minute) or video tokens (per 1M tokens) on a line of their own.
     */
    VideoPrice?: AvatarVideoPrice;
}

/** The output tokens the turn's avatar video counts as: Google's 6,192 tokens a second over its 2.5 s. */
const RD15_VIDEO_TOKENS = 15480;
/** One turn's usage, as the Gemini driver reports it; output video seconds and tokens stand in for an avatar's. */
const RD15_TURN: RealtimeUsage = {
    InputTokens: 1200,
    OutputTokens: 300 + RD15_VIDEO_TOKENS,
    InputTokenDetails: { AudioTokens: 1000, TextTokens: 200 },
    OutputTokenDetails: { AudioTokens: 300, VideoTokens: RD15_VIDEO_TOKENS, VideoSeconds: 2.5 },
};
/** The turn's output tokens, video included. */
const RD15_OUTPUT_TOKENS = 300 + RD15_VIDEO_TOKENS;
/** A duration-only update (a running total), as GPT-Live reports it. */
const RD15_DURATION: RealtimeUsage = { InputTokens: 0, OutputTokens: 0, DurationSeconds: 42 };
/** What the session reports while it closes, as a Gemini avatar session does: avatar seconds not reported yet. */
const RD15_CLOSE: RealtimeUsage = { InputTokens: 0, OutputTokens: 0, OutputTokenDetails: { VideoSeconds: 1.5 } };
/** The output video seconds the run must store and price: the turn's 2.5 s and the 1.5 s reported while closing. */
const RD15_VIDEO_SECONDS = 4;
/** Usage reported after the session was closed: never stored. */
const RD15_LATE: RealtimeUsage = { InputTokens: 999, OutputTokens: 999 };

/** Whether an agent has the active system prompt that gives its voice session a co-agent prompt run (first by ExecutionOrder). */
function hasActiveSystemPrompt(agentID: string): boolean {
    const engine = AIEngine.Instance;
    const first = (engine.AgentPrompts ?? [])
        .filter(ap => UUIDsEqual(ap.AgentID, agentID) && ap.Status === 'Active')
        .sort((a, b) => a.ExecutionOrder - b.ExecutionOrder)[0];
    return !!first && (engine.Prompts ?? []).some(p => UUIDsEqual(p.ID, first.PromptID));
}

/**
 * A model-vendor row's avatar video price and unit, from its resolved configuration; `undefined` when it has none. Only
 * an inference provider's row prices a run's video.
 */
function avatarVideoPrice(row: MJAIModelVendorEntity): AvatarVideoPrice | undefined {
    const engine = AIEngineBase.Instance;
    if (!engine.IsInferenceProvider(row)) {
        return undefined;
    }
    const price = engine.GetEffectiveModelConfiguration(row.ModelID, row.ID)?.Realtime?.Pricing?.AvatarVideoOutput;
    return typeof price?.Price === 'number' && price.Unit ? { Price: price.Price, Unit: price.Unit } : undefined;
}

/**
 * The video line a price writes, as `[Measure, Output, Cost]`: the seconds at a per-minute price, the video tokens at
 * a per-token price.
 */
function expectedVideoLine(price: AvatarVideoPrice, seconds: number, videoTokens: number): [string, number, number] {
    return price.Unit === 'Per 1M Tokens'
        ? ['Tokens', videoTokens, RoundCost((videoTokens / 1_000_000) * price.Price)]
        : ['Seconds', seconds, RoundCost((seconds / 60) * price.Price)];
}

/**
 * An active Realtime co-agent with a system prompt, and a Realtime model-vendor pair: one with a Tokens price and an
 * avatar video price when there is one (Gemini 3.8 Live on Vertex AI), else one with a Tokens price, else any.
 */
function findBridgedUsageFixture(): BridgedUsageFixture | undefined {
    const engine = AIEngine.Instance;
    const realtimeType = (engine.AgentTypes ?? []).find(t => t.Name?.trim().toLowerCase() === REALTIME_AGENT_TYPE_NAME.toLowerCase());
    const coAgent = realtimeType
        ? (engine.Agents ?? []).find(a => a.Status === 'Active' && UUIDsEqual(a.TypeID, realtimeType.ID) && hasActiveSystemPrompt(a.ID))
        : undefined;
    const realtimeModels = (engine.Models ?? []).filter(m => m.IsActive && m.AIModelType?.trim().toLowerCase() === 'realtime');
    const realtimeModelIds = new UUIDSet(realtimeModels.map(m => m.ID));
    const pairs = (engine.ModelVendors ?? []).filter(mv => realtimeModelIds.Has(mv.ModelID));
    const priced = pairs.filter(mv => AIEngineBase.Instance.GetActiveModelCost(mv.ModelID, mv.VendorID, 'Realtime', 'Tokens') !== null);
    const videoPriced = priced.find(mv => avatarVideoPrice(mv) !== undefined);
    const pair = videoPriced ?? priced[0] ?? pairs[0];
    if (!coAgent || !pair) {
        return undefined;
    }
    const videoPrice = videoPriced ? avatarVideoPrice(videoPriced) : undefined;
    return {
        CoAgent: coAgent,
        ModelID: pair.ModelID,
        VendorID: pair.VendorID,
        Priced: priced.length > 0,
        ...(videoPrice !== undefined ? { VideoPrice: videoPrice } : {}),
    };
}

/** The prep a host hands the wiring after `PrepareRealtimeSessionParams`: the co-agent and the resolved model's ids. */
function bridgedUsagePrep(fixture: BridgedUsageFixture): RealtimeSessionParamsPrep {
    return {
        Success: true,
        CoAgent: fixture.CoAgent,
        Resolution: { Model: new UnopenedRealtimeModel(''), ModelID: fixture.ModelID, VendorID: fixture.VendorID, APIName: 'rd15-unopened' },
    };
}

/** Loads one row fresh from the database (no cache). */
async function loadFresh<T extends BaseEntity>(entityName: string, id: string, user: UserInfo): Promise<T | undefined> {
    const r = await new RunView().RunView<T>(
        { EntityName: entityName, ExtraFilter: `ID='${id}'`, ResultType: 'entity_object', BypassCache: true }, user,
    );
    return r.Success ? r.Results?.[0] : undefined;
}

/** The stored record's quantities, as RD15 reads them back. */
interface StoredRealtimeUsage {
    Input?: { AudioTokens?: number; TextTokens?: number };
    Output?: { AudioTokens?: number; VideoSeconds?: number };
    DurationSeconds?: number;
}

/** Asserts the prompt run holds the turn's tokens and record and what the session reported while closing, finalized, and nothing from after close. */
function assertPromptRunUsage(promptRun: MJAIPromptRunEntity): void {
    AssertEqual(promptRun.TokensPrompt, 1200, 'TokensPrompt holds the reported input (the late update not added)');
    AssertEqual(promptRun.TokensCompletion, RD15_OUTPUT_TOKENS, 'TokensCompletion holds the reported output, video tokens included');
    AssertEqual(promptRun.TokensUsed, 1200 + RD15_OUTPUT_TOKENS, 'TokensUsed is their sum');
    AssertEqual(promptRun.Status, 'Completed', 'the prompt run was finalized');
    Assert(promptRun.CompletedAt != null, 'finalize stamped CompletedAt');
    const details: { RealtimeUsage?: StoredRealtimeUsage } = JSON.parse(promptRun.ModelSpecificResponseDetails ?? '{}');
    const record = details.RealtimeUsage;
    AssertEqual(record?.Input?.AudioTokens, 1000, 'RealtimeUsage.Input.AudioTokens');
    AssertEqual(record?.Input?.TextTokens, 200, 'RealtimeUsage.Input.TextTokens');
    AssertEqual(record?.Output?.AudioTokens, 300, 'RealtimeUsage.Output.AudioTokens');
    AssertEqual(record?.Output?.VideoSeconds, RD15_VIDEO_SECONDS,
        "RealtimeUsage.Output.VideoSeconds: the turn's 2.5 s and the 1.5 s the session reported while closing");
    AssertEqual(record?.DurationSeconds, 42, 'RealtimeUsage.DurationSeconds (a running total)');
}

/**
 * Asserts finalize priced the run's avatar video on a line of its own at the pair's price (per minute: its 4 s, the
 * 1.5 s the session reported while closing included; per 1M tokens: the turn's video tokens), and that the run's cost
 * is the sum of its lines.
 */
function assertVideoPriced(promptRun: MJAIPromptRunEntity, price: AvatarVideoPrice | undefined): void {
    if (price === undefined) {
        console.warn('  ⚠ realtime-deterministic.RD15: the video line not asserted — no Realtime model-vendor pair with an active '
            + 'Tokens price has a Realtime.Pricing.AvatarVideoOutput price');
        return;
    }
    const lines = ReadCostLines(promptRun.ModelSpecificResponseDetails);
    const video = lines.find(line => line.Modality === 'Video');
    Assert(!!video, 'finalize wrote no video cost line: the stored avatar video went unpriced');
    AssertEqual(
        JSON.stringify([video?.Measure, video?.Output, video?.Cost]),
        JSON.stringify(expectedVideoLine(price, RD15_VIDEO_SECONDS, RD15_VIDEO_TOKENS)),
        `the video line prices the stored video at the ${price.Unit} price`,
    );
    // Each line is rounded to 8 decimals, so the lines' sum may differ from Cost in the last place.
    const linesTotal = lines.reduce((sum, line) => sum + line.Cost, 0);
    Assert(Math.abs(Number(promptRun.Cost) - linesTotal) < 1e-7, `Cost should be the sum of its lines (${linesTotal}), was ${promptRun.Cost}`);
}

/** Asserts the run was priced at finalize (when it can be), its video on a line of its own, and that the co-agent run carries its totals. */
function assertPricedAndRolledUp(promptRun: MJAIPromptRunEntity, coAgentRun: MJAIAgentRunEntity, mustBePriced: boolean, videoPrice: AvatarVideoPrice | undefined): void {
    if (mustBePriced) {
        Assert(promptRun.Cost != null, 'an active Tokens price exists and pricing runs on this Save path, yet finalize left Cost NULL');
        assertVideoPriced(promptRun, videoPrice);
    } else {
        console.warn('  ⚠ realtime-deterministic.RD15: cost not asserted — no Realtime model-vendor pair has an active Tokens price, '
            + 'or the prompt run server subclass (pricing) is not active on this Save path');
    }
    AssertEqual(coAgentRun.TotalPromptTokensUsed, 1200, 'co-agent run TotalPromptTokensUsed (roll-up)');
    AssertEqual(coAgentRun.TotalCompletionTokensUsed, RD15_OUTPUT_TOKENS, 'co-agent run TotalCompletionTokensUsed (roll-up)');
    const expectedCost = promptRun.TotalCost ?? promptRun.Cost ?? 0;
    Assert(Math.abs((coAgentRun.TotalCost ?? 0) - expectedCost) < 1e-9, `co-agent run TotalCost ${coAgentRun.TotalCost} != prompt run ${expectedCost}`);
}

/**
 * Wires a usage-only stand-in session through the real `WireBridgeRealtimeSession`, reports a turn and a duration,
 * closes it (the session reports its last avatar seconds while closing, then the close finalizes the runs), reports
 * once more, and checks what landed. Adds the co-agent run it created to `cleanup` as soon as it exists, so the caller
 * deletes it even when an assertion fails.
 */
async function runBridgedUsageScenario(ctx: IntegrationCheckContext, fixture: BridgedUsageFixture, cleanup: string[]): Promise<void> {
    const session = new UsageReportingSession();
    const input: PrepareClientSessionInput = { TargetAgentID: fixture.CoAgent.ID, AgentSessionID: '', UserID: ctx.User.ID };
    const runtime = await new UsageCheckSessionService().WireBridgeRealtimeSession(session, input, bridgedUsagePrep(fixture), ctx.User, ctx.Provider);
    const coAgentRunID = runtime.CoAgentRunID;
    const promptRunID = runtime.PromptRunID;
    if (coAgentRunID) {
        cleanup.push(coAgentRunID);
    }
    if (!coAgentRunID || !promptRunID) {
        Assert(false, 'the wiring created no co-agent run and prompt run: the usage has nowhere to land');
        return;
    }
    session.Report(RD15_TURN);
    session.Report(RD15_DURATION);
    await session.Close();
    session.Report(RD15_LATE);
    // The agent run is read first: prompt-run-linkage.test.ts scans the text after each prompt-run query for the
    // agent-run id column, which AIPromptRun does not have.
    const coAgentRun = await loadFresh<MJAIAgentRunEntity>('MJ: AI Agent Runs', coAgentRunID, ctx.User);
    const promptRun = await loadFresh<MJAIPromptRunEntity>('MJ: AI Prompt Runs', promptRunID, ctx.User);
    Assert(!!promptRun && !!coAgentRun, 'the co-agent prompt run or agent run did not read back');
    if (promptRun && coAgentRun) {
        assertPromptRunUsage(promptRun);
        const pricingActive = serverInvariantsActive(ctx.Provider.ProviderType, 'MJ: AI Prompt Runs');
        assertPricedAndRolledUp(promptRun, coAgentRun, fixture.Priced && pricingActive, fixture.VideoPrice);
    }
}

/**
 * What an app that owns its `MJ: AI Agent Sessions` class registers (bizapps-caliber does, #6010): a class that
 * extends the GENERATED entity, ranked above MJ's server subclass. Every save in such a host skips
 * `MJAIAgentSessionEntityServer`, so RD19 proves the recording ledger needs no server subclass to survive a stale save.
 */
class AppOwnedSessionEntity extends MJAIAgentSessionEntity {}

const SESSION_ENTITY = 'MJ: AI Agent Sessions';

/**
 * Makes {@link AppOwnedSessionEntity} win the factory for `MJ: AI Agent Sessions` for the length of `body`, then
 * re-registers the class that won before, above it: the ClassFactory has no unregister, and other checks in this
 * process must keep getting the server subclass.
 */
async function withAppOwnedSessionClass<T>(body: () => Promise<T>): Promise<T> {
    const factory = MJGlobal.Instance.ClassFactory;
    const previous = factory.GetRegistration(BaseEntity, SESSION_ENTITY);
    const appPriority = (previous?.Priority ?? 0) + 1;
    factory.Register(BaseEntity, AppOwnedSessionEntity, SESSION_ENTITY, appPriority);
    try {
        return await body();
    } finally {
        if (previous) {
            factory.Register(BaseEntity, previous.SubClass, SESSION_ENTITY, appPriority + 1);
        }
    }
}

export const RealtimeDeterministicChecks: NamedCheck[] = [
    {
        Id: 'realtime-deterministic.RD1',
        Name: 'RD1: seeded agent-channel metadata is coherent (names, JSON ConfigSchema, typed TransportType)',
        Fn: async (ctx): Promise<void> => {
            const r = await new RunView().RunView<MJAIAgentChannelEntity>(
                { EntityName: 'MJ: AI Agent Channels', ResultType: 'entity_object' }, ctx.User,
            );
            Assert(r.Success, `channels load failed: ${r.ErrorMessage}`);
            if (r.Results.length === 0) {
                SkipCheck('no MJ: AI Agent Channels seeded in this deployment '
                    + '(push metadata/ai-agent-channels to exercise this check)');
            }
            for (const channel of r.Results) {
                Assert(channel.Name.trim().length > 0, `channel ${channel.ID} has an empty Name`);
                // Schema-driven (never a hand-copied union): the generated zod union is the CHECK-constraint truth.
                Assert(MJAIAgentChannelSchema.shape.TransportType.safeParse(channel.TransportType).success,
                    `channel '${channel.Name}' has TransportType '${channel.TransportType}' outside the generated union`);
                if (channel.ConfigSchema) {
                    try {
                        JSON.parse(channel.ConfigSchema);
                    } catch {
                        Assert(false, `channel '${channel.Name}' ConfigSchema is not valid JSON`);
                    }
                }
            }
            const active = r.Results.filter(c => c.IsActive).length;
            console.log(`      → ${r.Results.length} channels coherent (${active} active)`);
        }
    },
    {
        Id: 'realtime-deterministic.RD2',
        Name: "RD2: every active Realtime-type AI model has a vendor row carrying a non-empty DriverClass",
        Fn: async (ctx): Promise<void> => {
            const realtimeTypeID = await firstID('MJ: AI Model Types', ctx.User, `Name='Realtime'`);
            if (!realtimeTypeID) {
                SkipCheck("no 'Realtime' row in MJ: AI Model Types (realtime stack not seeded)");
            }
            const models = await new RunView().RunView<{ ID: string; Name: string }>(
                {
                    EntityName: 'MJ: AI Models',
                    Fields: ['ID', 'Name'],
                    ExtraFilter: `AIModelTypeID='${realtimeTypeID}' AND IsActive=1`,
                    ResultType: 'simple'
                }, ctx.User,
            );
            Assert(models.Success, `realtime models load failed: ${models.ErrorMessage}`);
            if (models.Results.length === 0) {
                SkipCheck('no active Realtime models seeded');
            }
            const idList = models.Results.map(m => `'${m.ID}'`).join(',');
            const vendors = await new RunView().RunView<MJAIModelVendorEntity>(
                { EntityName: 'MJ: AI Model Vendors', ExtraFilter: `ModelID IN (${idList})`, ResultType: 'entity_object' }, ctx.User,
            );
            Assert(vendors.Success, `model vendors load failed: ${vendors.ErrorMessage}`);
            for (const model of models.Results) {
                const withDriver = vendors.Results.filter(v => UUIDsEqual(v.ModelID, model.ID) && (v.DriverClass ?? '').trim().length > 0);
                Assert(withDriver.length > 0,
                    `Realtime model '${model.Name}' has no MJ: AI Model Vendors row with a DriverClass — it can never be instantiated`);
            }
            console.log(`      → ${models.Results.length} active Realtime models all wired to a DriverClass-bearing vendor`);
        }
    },
    {
        Id: 'realtime-deterministic.RD3',
        Name: 'RD3: co-agent pairing junction integrity (targets present, no duplicate pairs, ≤1 default per (CoAgent, Type))',
        Fn: async (ctx): Promise<void> => {
            const r = await new RunView().RunView<MJAIAgentCoAgentEntity>(
                { EntityName: 'MJ: AI Agent Co Agents', ResultType: 'entity_object' }, ctx.User,
            );
            Assert(r.Success, `co-agent junction load failed: ${r.ErrorMessage}`);
            if (r.Results.length === 0) {
                SkipCheck('no MJ: AI Agent Co Agents rows seeded');
            }
            const pairKeys = new Set<string>();
            const defaultsPerCoAgentType = new Map<string, number>();
            for (const row of r.Results) {
                Assert(row.CoAgentID.trim().length > 0, `pairing ${row.ID} has an empty CoAgentID`);
                Assert(!!row.TargetAgentID || !!row.TargetAgentTypeID,
                    `pairing ${row.ID} names neither a TargetAgentID nor a TargetAgentTypeID — it can never resolve a target`);
                const pairKey = `${NormalizeUUID(row.CoAgentID)}|${NormalizeUUID(row.TargetAgentID ?? '')}|${NormalizeUUID(row.TargetAgentTypeID ?? '')}|${row.Type}`;
                Assert(!pairKeys.has(pairKey), `duplicate co-agent pairing: ${pairKey}`);
                pairKeys.add(pairKey);
                if (row.IsDefault && row.Status === 'Active') {
                    const defaultKey = `${NormalizeUUID(row.CoAgentID)}|${row.Type}|${row.TargetAgentID ? 'agent' : 'type'}`;
                    const count = (defaultsPerCoAgentType.get(defaultKey) ?? 0) + 1;
                    defaultsPerCoAgentType.set(defaultKey, count);
                    Assert(count === 1, `more than one Active IsDefault pairing for (CoAgent, Type) key '${defaultKey}'`);
                }
            }
            console.log(`      → ${r.Results.length} pairings coherent (${defaultsPerCoAgentType.size} default slots)`);
        }
    },
    {
        Id: 'realtime-deterministic.RD4',
        Name: 'RD4: an agent-session row round-trips its lifecycle fields (and PINS that the EntityServer guards only the server-decided Config keys)',
        Fn: async (ctx): Promise<void> => {
            const session = await buildSessionFixture(ctx.User);
            if (!session) {
                SkipCheck('no MJ: AI Agents row available to anchor a session fixture');
            }
            try {
                Assert(await session.Save(), `session fixture save failed: ${session.LatestResult?.CompleteMessage}`);
                const reload = await new RunView().RunView<MJAIAgentSessionEntity>(
                    { EntityName: 'MJ: AI Agent Sessions', ExtraFilter: `ID='${session.ID}'`, ResultType: 'entity_object', BypassCache: true }, ctx.User,
                );
                const persisted = reload.Results?.[0];
                Assert(!!persisted, 'session fixture did not read back');
                AssertEqual(persisted!.Status, 'Active', 'session Status (typed union) persisted');
                Assert(UUIDsEqual(persisted!.UserID, ctx.User.ID), 'session UserID persisted');

                // Close it through the entity layer (the terminal shape the janitor writes).
                persisted!.Status = 'Closed';
                persisted!.CloseReason = 'Explicit';
                persisted!.ClosedAt = new Date();
                Assert(await persisted!.Save(), `session close save failed: ${persisted!.LatestResult?.CompleteMessage}`);
                AssertEqual(persisted!.Status, 'Closed', 'session close round-trip');

                // The save above succeeding WITHOUT a live session is itself a finding worth pinning:
                console.warn('  ⚠ PRODUCT NOTE (realtime-deterministic.RD4): MJ: AI Agent Sessions has an *EntityServer subclass, but it guards ONLY '
                    + 'the server-decided Config keys (identityVerification, maxSessionDeadlineIso); the other session invariants (CanRun '
                    + 'authorization, conversation resolution, terminal-close idempotency) live only in SessionManager and are bypassable '
                    + 'by any direct entity Save.');
            } finally {
                if (session.IsSaved) {
                    await session.Delete().catch(() => undefined);
                }
            }
            console.log('      → session lifecycle fields round-trip; fixture removed');
        }
    },
    {
        Id: 'realtime-deterministic.RD5',
        Name: 'RD5: bridge-provider EntityServer invariants — unknown/non-boolean feature flags are refused, valid rows save',
        Fn: async (ctx): Promise<void> => {
            const entityName = 'MJ: AI Bridge Providers';
            if (!new Metadata().EntityByName(entityName)) { // global-provider-ok: integration test script — single-provider process by design
                SkipCheck(`entity '${entityName}' not in metadata (bridge stack not installed)`);
            }
            if (!serverInvariantsActive(ctx.Provider.ProviderType, entityName)) {
                SkipCheck('the bridge *EntityServer subclass is not registered in this '
                    + 'process and the run is not over the wire, so invariants cannot be observed');
            }

            // Negative 1: unknown feature flag must be refused (never persisted).
            const badKey = await buildProviderFixture(ctx.User);
            badKey.SupportedFeatures = JSON.stringify({ NotARealFlag: true });
            try {
                AssertEqual(await badKey.Save(), false, 'a SupportedFeatures payload with an unknown flag must be refused');
                Assert((badKey.LatestResult?.CompleteMessage ?? '').includes('unknown feature flag'),
                    `refusal must name the unknown flag, got: ${badKey.LatestResult?.CompleteMessage}`);

                // Negative 2: a known flag with a non-boolean value must be refused.
                const badValue = await buildProviderFixture(ctx.User);
                badValue.SupportedFeatures = JSON.stringify({ AudioIn: 'yes' });
                AssertEqual(await badValue.Save(), false, 'a non-boolean feature-flag value must be refused');

                // Positive: a well-formed (Disabled, inert) provider saves and reads back.
                const good = await buildProviderFixture(ctx.User);
                try {
                    Assert(await good.Save(), `valid bridge provider save failed: ${good.LatestResult?.CompleteMessage}`);
                    AssertEqual(good.Status, 'Disabled', 'fixture provider stays Disabled (inert)');
                } finally {
                    if (good.IsSaved) {
                        await good.Delete().catch(() => undefined);
                    }
                }
            } finally {
                if (badKey.IsSaved) {
                    await badKey.Delete().catch(() => undefined); // defensive — a refused save should never persist
                }
            }
            console.log('      → SupportedFeatures/DriverClass invariants enforced on the real Save path');
        }
    },
    {
        Id: 'realtime-deterministic.RD6',
        Name: 'RD6: session-bridge EntityServer invariants — outbound target, status↔timestamp, close-reason coherence',
        Fn: async (ctx): Promise<void> => {
            const entityName = 'MJ: AI Agent Session Bridges';
            if (!new Metadata().EntityByName(entityName)) { // global-provider-ok: integration test script — single-provider process by design
                SkipCheck(`entity '${entityName}' not in metadata (bridge stack not installed)`);
            }
            if (!serverInvariantsActive(ctx.Provider.ProviderType, entityName)) {
                SkipCheck('the session-bridge *EntityServer subclass is not registered '
                    + 'in this process and the run is not over the wire');
            }
            const session = await buildSessionFixture(ctx.User);
            if (!session) {
                SkipCheck('no MJ: AI Agents row available to anchor the session fixture');
            }
            const provider = await buildProviderFixture(ctx.User);
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            let goodBridge: MJAIAgentSessionBridgeEntity | undefined;
            try {
                Assert(await session.Save(), `session fixture save failed: ${session.LatestResult?.CompleteMessage}`);
                Assert(await provider.Save(), `provider fixture save failed: ${provider.LatestResult?.CompleteMessage}`);

                const buildBridge = async (): Promise<MJAIAgentSessionBridgeEntity> => {
                    const bridge = await md.GetEntityObject<MJAIAgentSessionBridgeEntity>(entityName, ctx.User);
                    bridge.NewRecord();
                    bridge.AgentSessionID = session.ID;
                    bridge.ProviderID = provider.ID;
                    bridge.Direction = 'Inbound';
                    bridge.JoinMethod = 'OnDemand';
                    bridge.TurnMode = 'Passive';
                    bridge.Status = 'Pending';
                    bridge.Config_ = JSON.stringify({ tag: TAG });
                    return bridge;
                };

                // Negative 1: an Outbound bridge with no Address/ExternalConnectionID has nowhere to go.
                const noTarget = await buildBridge();
                noTarget.Direction = 'Outbound';
                AssertEqual(await noTarget.Save(), false, 'an Outbound bridge without Address/ExternalConnectionID must be refused');
                Assert((noTarget.LatestResult?.CompleteMessage ?? '').includes('Outbound bridge'),
                    `refusal must explain the missing outbound target, got: ${noTarget.LatestResult?.CompleteMessage}`);

                // Negative 2: Status 'Connected' without ConnectedAt breaks duration metrics.
                const noTimestamp = await buildBridge();
                noTimestamp.Status = 'Connected';
                AssertEqual(await noTimestamp.Save(), false, "Status 'Connected' without ConnectedAt must be refused");

                // Negative 3: a CloseReason on a non-terminal bridge is incoherent.
                const earlyClose = await buildBridge();
                earlyClose.CloseReason = 'Explicit';
                AssertEqual(await earlyClose.Save(), false, 'a CloseReason on an active (Pending) bridge must be refused');

                // Positive: a coherent Inbound/Pending bridge saves.
                goodBridge = await buildBridge();
                Assert(await goodBridge.Save(), `valid session bridge save failed: ${goodBridge.LatestResult?.CompleteMessage}`);
            } finally {
                if (goodBridge?.IsSaved) {
                    await goodBridge.Delete().catch(() => undefined);
                }
                if (provider.IsSaved) {
                    await provider.Delete().catch(() => undefined);
                }
                if (session.IsSaved) {
                    await session.Delete().catch(() => undefined);
                }
            }
            console.log('      → outbound-target / status-timestamp / close-reason invariants enforced');
        }
    },
    {
        Id: 'realtime-deterministic.RD7',
        Name: 'RD7: the bridge driver registry resolves LoopbackBridge via ClassFactory (case-insensitive, no session started)',
        Fn: async (): Promise<void> => {
            const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeBridge, LOOPBACK_BRIDGE_DRIVER_CLASS);
            Assert(!!reg, `no @RegisterClass(BaseRealtimeBridge, '${LOOPBACK_BRIDGE_DRIVER_CLASS}') registration found`);
            const sub: unknown = reg!.SubClass;
            Assert(typeof sub === 'function' && (sub as { prototype: unknown }).prototype instanceof BaseRealtimeBridge,
                'the LoopbackBridge registration must subclass BaseRealtimeBridge');
            AssertEqual((sub as { name: string }).name, LoopbackBridge.name,
                'the registration must resolve the LoopbackBridge class itself');

            // Key matching is trim + case-insensitive — the same contract the engine relies on
            // when a metadata row stores a differently-cased DriverClass.
            const mangled = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRealtimeBridge, '  loopbackbridge  ');
            Assert(!!mangled && mangled.SubClass === reg!.SubClass,
                'driver-class key resolution must be trim + case-insensitive');
            console.log(`      → '${LOOPBACK_BRIDGE_DRIVER_CLASS}' resolves deterministically without starting a session`);
        }
    },
    {
        Id: 'realtime-deterministic.RD8',
        Name: 'RD8: the ML guidance matrix (Algorithms × Use Cases × Rankings) is referentially coherent',
        Fn: async (ctx): Promise<void> => {
            const rv = new RunView();
            const [algorithms, useCases, rankings] = await rv.RunViews([
                { EntityName: 'MJ: ML Algorithms', Fields: ['ID', 'Name'], ResultType: 'simple' },
                { EntityName: 'MJ: ML Algorithm Use Cases', Fields: ['ID', 'Name'], ResultType: 'simple' },
                { EntityName: 'MJ: ML Algorithm Use Case Rankings', ResultType: 'entity_object' },
            ], ctx.User);
            Assert(algorithms.Success && useCases.Success && rankings.Success,
                `guidance matrix load failed: ${algorithms.ErrorMessage || useCases.ErrorMessage || rankings.ErrorMessage}`);
            Assert(algorithms.Results.length > 0,
                'No MJ: ML Algorithms are seeded — run `mj sync push --include=ml-algorithms` first');
            if (rankings.Results.length === 0) {
                console.warn('  ⚠ realtime-deterministic.RD8 ranking legs SKIPPED — no MJ: ML Algorithm Use Case Rankings seeded');
                return;
            }
            const algorithmIDs = new Set((algorithms.Results as { ID: string }[]).map(a => NormalizeUUID(a.ID)));
            const useCaseIDs = new Set((useCases.Results as { ID: string }[]).map(u => NormalizeUUID(u.ID)));
            const pairs = new Set<string>();
            for (const ranking of rankings.Results as MJMLAlgorithmUseCaseRankingEntity[]) {
                Assert(algorithmIDs.has(NormalizeUUID(ranking.MLAlgorithmID)),
                    `ranking ${ranking.ID} references a missing algorithm '${ranking.MLAlgorithmID}'`);
                Assert(useCaseIDs.has(NormalizeUUID(ranking.MLAlgorithmUseCaseID)),
                    `ranking ${ranking.ID} references a missing use case '${ranking.MLAlgorithmUseCaseID}'`);
                Assert(ranking.SuitabilityScore >= 1 && ranking.SuitabilityScore <= 5,
                    `ranking ${ranking.ID} SuitabilityScore ${ranking.SuitabilityScore} outside the documented 1..5 band`);
                const pair = `${NormalizeUUID(ranking.MLAlgorithmID)}|${NormalizeUUID(ranking.MLAlgorithmUseCaseID)}`;
                Assert(!pairs.has(pair), `duplicate (algorithm, use case) ranking pair ${pair}`);
                pairs.add(pair);
            }
            console.log(`      → ${rankings.Results.length} rankings over ${algorithms.Results.length} algorithms × ${useCases.Results.length} use cases are coherent`);
        }
    },
    {
        Id: 'realtime-deterministic.RD9',
        Name: 'RD9: the lifecycle gate refuses deterministically — non-UUID id, leakage, missing reason, illegal jump',
        Fn: async (ctx): Promise<void> => {
            const gate = new Rd9Gate();
            const gateCtx = GateContexts.ForRequest({ ContextUser: ctx.User, Provider: ctx.Provider });
            const actor: Actor = { kind: 'human', userId: ctx.User.ID };

            // (1) Injection refusal (no fixture needed): a non-UUID id is model-not-found before any read.
            const injected = await gate.Evaluate({ modelId: `x' OR 1=1 --` }, actor, gateCtx);
            Assert(injected.Kind === 'refused' && injected.Refusal.kind === 'model-not-found', `a non-UUID model id must be refused model-not-found (got ${JSON.stringify(injected)})`);

            const algorithmID = await firstID('MJ: ML Algorithms', ctx.User);
            if (!algorithmID) {
                SkipCheck('no MJ: ML Algorithms seeded, so RD9\'s fixture legs cannot build a pipeline (run `mj sync push --include=ml-algorithms`); only the injection leg ran');
            }
            const targetEntityID = await firstID('MJ: Entities', ctx.User);
            Assert(!!targetEntityID, 'could not resolve a seed entity for the ML pipeline target');

            // Anti-vacuity: the stored gate record re-derives `model`, the envelope parses, and the importance is dominance-flagged.
            const guarded = GateRules.DecideGuardedGate(RD9_GATE.intervals, EvaluationProtocol.ToNonNegative(RD9_GATE.margin), RD9_GATE.guards);
            AssertEqual(guarded.Decision.outcome, 'model', 'precondition: the fixture gate record must re-derive decision model');
            const validationResults = Rd9Fixture.ValidationResults();
            Assert(TrainingRunResultsParser.ParseTrainingRunResults(validationResults).Ok, 'precondition: the fixture ValidationResults must parse as a completed ps-run-results/v2 envelope');
            Assert(DetectSingleFeatureDominance(RD9_IMPORTANCE, 0.6).Dominant, 'precondition: the fixture FeatureImportance must be dominance-flagged at threshold 0.6');

            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            const pipeline = await md.GetEntityObject<MJMLTrainingPipelineEntity>('MJ: ML Training Pipelines', ctx.User);
            const run = await md.GetEntityObject<MJMLTrainingRunEntity>('MJ: ML Training Runs', ctx.User);
            const model = await md.GetEntityObject<MJMLModelEntity>('MJ: ML Models', ctx.User);
            try {
                await Rd9Fixture.Create(pipeline, run, model, { AlgorithmID: algorithmID, TargetEntityID: targetEntityID!, ValidationResults: validationResults }, ctx.User);

                // (2) Illegal jump: the lifecycle table has no Draft → Published row, and Publish of the Draft model is withheld.
                Assert(!StatusWriteRules.IsAuthorisedTransition('Draft', 'Published'), 'Draft → Published must not be in the lifecycle table');
                const jump = await gate.Publish({ modelId: model.ID, purpose: 'publish', initiator: actor, signOffId: null, reason: null }, gateCtx);
                Assert(jump.Kind === 'withheld' && jump.Refusal.kind === 'illegal-transition', `Publish of a Draft model must be withheld illegal-transition (got ${JSON.stringify(jump)})`);
                AssertEqual(await Rd9Fixture.Status(model.ID, ctx.User), 'Draft', 'the illegal jump must leave the model Draft');

                // (3) Leakage: Evaluate moves it to Validated (the gate's own authorised write) and creates its four output
                // bindings from the stored semantics. A Publish is withheld at the stored inputs (no Training Snapshot,
                // D4-128), not thrown; the gate's leakage check refuses the stored flag.
                const evaluated = await gate.Evaluate({ modelId: model.ID }, actor, gateCtx);
                Assert(evaluated.Kind === 'evaluated' && evaluated.To === 'Validated', `Evaluate must move the model to Validated (got ${JSON.stringify(evaluated)})`);
                AssertEqual(await Rd9Fixture.BindingCount(model.ID, ctx.User), 4, 'Evaluate must create the four output bindings from the stored OutputSemantics');
                const request: PublishRequest = { modelId: model.ID, purpose: 'publish', initiator: actor, signOffId: null, reason: null };
                const withheld = await gate.Publish(request, gateCtx);
                Assert(
                    withheld.Kind === 'withheld' && withheld.Refusal.kind === 'not-servable' && withheld.Refusal.reason.includes('names no Training Snapshot') && withheld.Transient === false,
                    `Publish of a model with no Training Snapshot must be withheld not-servable, not transient (got ${JSON.stringify(withheld)})`,
                );
                const flagged = await gate.LeakageRefusal(model, request, gateCtx);
                Assert(
                    flagged !== null && flagged.kind === 'unacknowledged-leakage-flags' && flagged.flags.join(',') === 'single-feature-auc',
                    `the leakage check of a leakage-flagged model must refuse unacknowledged-leakage-flags [single-feature-auc] (got ${JSON.stringify(flagged)})`,
                );
                AssertEqual(await Rd9Fixture.Status(model.ID, ctx.User), 'Validated', 'the withheld publish must leave the model Validated');

                // (4) Missing reason: an archive without a reason is refused before any write.
                const archive = await gate.Archive(model.ID, '', actor, gateCtx);
                Assert(archive.Ok === false && 'kind' in archive.Refusal && archive.Refusal.kind === 'reason-required', `an archive without a reason must be refused reason-required (got ${JSON.stringify(archive)})`);

                AssertEqual(await Rd9Fixture.Status(model.ID, ctx.User), 'Validated', 'every refusal path must leave the model Validated');
                AssertEqual(await Rd9Fixture.PublishCount(model.ID, ctx.User), 0, 'no publish record may be written for the model');
            } finally {
                await Rd9Fixture.Delete(pipeline, run, model, ctx.User);
            }
            console.log('      → all four deterministic refusal paths hold on the lifecycle gate; the model never published');
        }
    },
    {
        Id: 'realtime-deterministic.RD10',
        Name: 'RD10: interaction records, events, links, computed duration, and append-only event guard',
        Fn: async (ctx): Promise<void> => {
            const md = ctx.Provider ?? new Metadata();
            if (!md.EntityByName('MJ: Interactions') || !md.EntityByName('MJ: Interaction Events')) {
                SkipCheck('MJ: Interactions not in metadata');
            }

            const lifecycle = InteractionLifecycleService.Instance;
            const startTime = new Date(Date.now() - 65_000); // 65 seconds ago
            const interaction = await lifecycle.CreateInteraction({
                Channel: 'Phone',
                Direction: 'Inbound',
                Status: 'Active',
                StartedAt: startTime,
                ContextUser: ctx.User,
                MetadataProvider: ctx.Provider,
            });

            if (!interaction || !interaction.ID) {
                Assert(false, 'Failed to create fixture interaction');
                return;
            }

            try {
                // Link the caller (ctx.User)
                const userEntity = md.EntityByName('MJ: Users');
                Assert(!!userEntity, 'MJ: Users entity not found');
                const link = await lifecycle.CreateLink({
                    InteractionID: interaction.ID,
                    EntityID: userEntity!.ID,
                    RecordID: ctx.User.ID,
                    Role: 'Caller',
                    ContextUser: ctx.User,
                    MetadataProvider: ctx.Provider,
                });
                Assert(!!link && !!link.ID, 'Failed to create interaction link');

                // Append an Offered event
                const offeredEvent = await lifecycle.RecordEvent({
                    InteractionID: interaction.ID,
                    EventType: 'Offered',
                    ContextUser: ctx.User,
                    MetadataProvider: ctx.Provider,
                    Details: { note: 'Offered to agent for test' },
                });
                Assert(!!offeredEvent && !!offeredEvent.ID, 'Failed to record Offered event');

                // Close interaction (65 seconds duration)
                const endedTime = new Date();
                const closed = await lifecycle.CloseInteraction({
                    InteractionID: interaction.ID,
                    EndedAt: endedTime,
                    Abandoned: false,
                    CostPerMinute: 0.02,
                    ContextUser: ctx.User,
                    MetadataProvider: ctx.Provider,
                });
                Assert(closed, 'Failed to close interaction');

                // Reload interaction and verify fields
                const reloaded = await md.GetEntityObject<MJInteractionEntity>('MJ: Interactions', ctx.User);
                Assert(await reloaded.Load(interaction.ID), 'Failed to reload interaction');
                AssertEqual(reloaded.Status, 'Ended', 'Interaction status should be Ended');
                Assert(!!reloaded.EndedAt, 'Interaction EndedAt should be populated');
                Assert((reloaded.CostEstimate ?? 0) > 0, `CostEstimate should be > 0, got ${reloaded.CostEstimate}`);

                // Query events and verify count
                const rv = new RunView();
                const eventsResult = await rv.RunView<MJInteractionEventEntity>({
                    EntityName: 'MJ: Interaction Events',
                    ExtraFilter: `InteractionID = '${interaction.ID}'`,
                    ResultType: 'entity_object',
                    OrderBy: 'OccurredAt ASC',
                }, ctx.User);
                Assert(eventsResult.Success, `Failed to query events: ${eventsResult.ErrorMessage}`);
                // Expected events: Created, Answered, Offered, Ended
                const types = eventsResult.Results.map(e => e.EventType);
                Assert(types.includes('Created'), 'Events should include Created');
                Assert(types.includes('Answered'), 'Events should include Answered');
                Assert(types.includes('Offered'), 'Events should include Offered');
                Assert(types.includes('Ended'), 'Events should include Ended');

                // Verify append-only invariant on events when server invariants are active
                if (serverInvariantsActive(ctx.Provider.ProviderType, 'MJ: Interaction Events')) {
                    const eventToMutate = eventsResult.Results[0];
                    let updateThrew = false;
                    try {
                        eventToMutate.Details = 'Illegal mutated details';
                        const saved = await eventToMutate.Save();
                        if (!saved) updateThrew = true;
                    } catch {
                        updateThrew = true;
                    }
                    Assert(updateThrew, 'Interaction event update must be refused by append-only guard');

                    let deleteThrew = false;
                    try {
                        const deleted = await eventToMutate.Delete();
                        if (!deleted) deleteThrew = true;
                    } catch {
                        deleteThrew = true;
                    }
                    Assert(deleteThrew, 'Interaction event delete must be refused by append-only guard');
                }
            } finally {
                if (ctx.Pool) {
                    const s = ctx.Schema ?? '__mj';
                    await ctx.Pool.request().query(`
                        DELETE FROM [${s}].[InteractionEvent] WHERE InteractionID = '${interaction.ID}';
                        DELETE FROM [${s}].[InteractionLink] WHERE InteractionID = '${interaction.ID}';
                        DELETE FROM [${s}].[Interaction] WHERE ID = '${interaction.ID}';
                    `).catch(() => undefined);
                } else if (interaction.IsSaved) {
                    await interaction.Delete().catch(() => undefined);
                }
            }
            console.log('      → interaction lifecycle, computed duration/cost, and append-only event guard hold');
        }
    },
    {
        Id: 'realtime-deterministic.RD11',
        Name: 'RD11: durable hand-off offers transition state with compare-and-set concurrency guard',
        Fn: async (ctx): Promise<void> => {
            const md = ctx.Provider ?? new Metadata();
            if (!md.EntityByName('MJ: Interaction Offers')) {
                SkipCheck('MJ: Interaction Offers not in metadata');
            }

            const registry = HandoffOfferRegistry.Instance;
            const roomName = `it-rd11-room-${Date.now()}`;
            const offer = await registry.Create({
                RoomName: roomName,
                TargetUserID: ctx.User.ID,
                Mode: 'warm',
                Summary: 'Integration test offer for RD11',
                CallerLabel: 'Integration Test Caller',
                AgentName: 'TestAgent',
                ContextUser: ctx.User,
                Provider: ctx.Provider,
            });

            if (!offer || !offer.OfferID) {
                Assert(false, 'Failed to create durable hand-off offer');
                return;
            }
            AssertEqual(offer.Status, 'Pending', 'Initial offer status must be Pending');

            let raceInteractionID: string | undefined;
            let raceOffer1ID: string | undefined;
            let raceOffer2ID: string | undefined;

            try {
                // 1. Refuse resolution by wrong target user
                const wrongUserRes = await registry.ResolveForUser(
                    offer.OfferID,
                    '00000000-0000-0000-0000-000000000000',
                    'Accepted',
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(wrongUserRes.Ok, false, 'Resolving offer for unauthorized user must fail');

                // 2. Accept offer on behalf of target user
                const acceptRes = await registry.ResolveForUser(
                    offer.OfferID,
                    ctx.User.ID,
                    'Accepted',
                    ctx.User,
                    ctx.Provider,
                );
                Assert(acceptRes.Ok, `Accepting offer failed: ${acceptRes.Ok ? '' : acceptRes.Reason}`);
                if (acceptRes.Ok) {
                    AssertEqual(acceptRes.Offer.Status, 'Accepted', 'Offer status must transition to Accepted');
                }

                // 3. Compare-and-set guard: attempting a second resolution must fail
                const raceRes = await registry.ResolveForUser(
                    offer.OfferID,
                    ctx.User.ID,
                    'Declined',
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(raceRes.Ok, false, 'CAS guard: resolving an already resolved offer must fail');

                // 4. Real DB CAS race test: two concurrent accepts against the real database for offers sharing an InteractionID.
                // Exactly one should win, enforced by UX_InteractionOffer_OneAccepted, and the loser should get OFFER_UNAVAILABLE.
                const interaction = await md.GetEntityObject<MJInteractionEntity>('MJ: Interactions', ctx.User);
                interaction.Channel = 'Web';
                interaction.Direction = 'Inbound';
                interaction.RoomName = `it-rd11-race-${Date.now()}`;
                interaction.Status = 'Active';
                interaction.StartedAt = new Date();
                Assert(await interaction.Save(), 'Failed to create interaction for race check');
                raceInteractionID = interaction.ID;

                const raceOffer1 = await registry.Create({
                    InteractionID: interaction.ID,
                    RoomName: interaction.RoomName,
                    TargetUserID: ctx.User.ID,
                    Mode: 'warm',
                    Summary: 'Concurrent offer 1 for RD11',
                    CallerLabel: 'Race Caller 1',
                    AgentName: 'TestAgent',
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                const raceOffer2 = await registry.Create({
                    InteractionID: interaction.ID,
                    RoomName: interaction.RoomName,
                    TargetUserID: ctx.User.ID,
                    Mode: 'warm',
                    Summary: 'Concurrent offer 2 for RD11',
                    CallerLabel: 'Race Caller 2',
                    AgentName: 'TestAgent',
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                });
                Assert(!!raceOffer1 && !!raceOffer1.OfferID, 'Failed to create raceOffer1');
                Assert(!!raceOffer2 && !!raceOffer2.OfferID, 'Failed to create raceOffer2');
                if (!raceOffer1 || !raceOffer2) {
                    return;
                }
                raceOffer1ID = raceOffer1.OfferID;
                raceOffer2ID = raceOffer2.OfferID;

                const [res1, res2] = await Promise.all([
                    registry.ResolveForUser(raceOffer1.OfferID, ctx.User.ID, 'Accepted', ctx.User, ctx.Provider),
                    registry.ResolveForUser(raceOffer2.OfferID, ctx.User.ID, 'Accepted', ctx.User, ctx.Provider),
                ]);

                const successCount = (res1.Ok ? 1 : 0) + (res2.Ok ? 1 : 0);
                AssertEqual(successCount, 1, 'Exactly one concurrent accept must succeed under UX_InteractionOffer_OneAccepted');
                const loser = res1.Ok ? res2 : res1;
                AssertEqual(loser.Ok, false, 'Losing accept must have Ok === false');
                if (!loser.Ok) {
                    AssertEqual(loser.Reason, OFFER_UNAVAILABLE, `Losing accept must receive OFFER_UNAVAILABLE, got ${loser.Reason}`);
                }
            } finally {
                const s = ctx.Schema ?? '__mj';
                const offerIDs = [offer.OfferID, raceOffer1ID, raceOffer2ID].filter(Boolean).map(id => `'${id}'`).join(',');
                const isPg = ctx.Provider instanceof DatabaseProviderBase && ctx.Provider.PlatformKey === 'postgresql';
                const qt = (name: string): string => isPg ? `"${s}"."${name}"` : `[${s}].[${name}]`;
                const qc = (name: string): string => isPg ? `"${name}"` : `[${name}]`;
                const execCleanup = async (sql: string): Promise<void> => {
                    if (ctx.Pool) {
                        await ctx.Pool.request().query(sql).catch(() => undefined);
                    } else if (ctx.Provider instanceof DatabaseProviderBase) {
                        await ctx.Provider.ExecuteSQL(sql).catch(() => undefined);
                    }
                };
                if (offerIDs.length > 0) {
                    await execCleanup(`DELETE FROM ${qt('InteractionOffer')} WHERE ${qc('ID')} IN (${offerIDs});`);
                }
                if (raceInteractionID) {
                    await execCleanup(`DELETE FROM ${qt('Interaction')} WHERE ${qc('ID')} = '${raceInteractionID}';`);
                }
                await execCleanup(`DELETE FROM ${qt('Interaction')} WHERE ${qc('RoomName')} = '${roomName}';`);
            }
            console.log('      → durable offer creation, user authorization, and CAS guard hold (including real DB race)');
        }
    },
    {
        Id: 'realtime-deterministic.RD12',
        Name: 'RD12: LiveKit room authorization enforces participant, host, cancelled meeting, and ad-hoc rules',
        Fn: async (ctx): Promise<void> => {
            const md = ctx.Provider ?? new Metadata();
            if (!md.EntityByName('MJ: Meetings') || !md.EntityByName('MJ: Meeting Participants')) {
                SkipCheck('MJ: Meetings not in metadata');
            }

            const authService = RoomAuthorizationService.Instance;

            // 1. Ad-hoc unlinked room is accessible to authenticated users
            const adHocRoom = `it-rd12-adhoc-${Date.now()}`;
            const adHocAuth = await authService.AuthorizeRoomAccess(adHocRoom, ctx.User, ctx.Provider);
            AssertEqual(adHocAuth.Authorized, true, 'Ad-hoc room must be accessible to authenticated user');

            // 2. Unauthenticated access is refused
            const unauth = await authService.AuthorizeRoomAccess(adHocRoom, null as unknown as UserInfo, ctx.Provider);
            AssertEqual(unauth.Authorized, false, 'Unauthenticated access must be refused');

            // 3. Resolve a secondary user from DB for participant testing
            const secondaryUserID = await firstID('MJ: Users', ctx.User, `ID <> '${ctx.User.ID}'`);
            if (!secondaryUserID) {
                console.warn('  ⚠ realtime-deterministic.RD12 participant legs SKIPPED — only 1 user in DB');
                return;
            }
            const uiRole = ctx.Provider.Roles.find((r) => r.Name === 'UI');
            const roleID = uiRole?.ID ?? 'e0afccec-6a37-ef11-86d4-000d3a4e707e';
            const secondaryUserEntity = await md.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
            Assert(await secondaryUserEntity.Load(secondaryUserID), 'Failed to load secondary user');
            const secondaryUser = new UserInfo(ctx.Provider, {
                ID: secondaryUserEntity.ID,
                Name: secondaryUserEntity.Name,
                Email: secondaryUserEntity.Email,
                IsActive: true,
                UserRoles: [
                    new UserRoleInfo({
                        UserID: secondaryUserEntity.ID,
                        RoleID: roleID,
                        Role: 'UI',
                        User: secondaryUserEntity.Name,
                    }),
                ],
            });
            Assert(!UUIDsEqual(secondaryUser.ID, ctx.User.ID), 'Secondary user must be distinct from context user');

            // Create a meeting fixture
            const meetingRoom = `it-rd12-meet-${Date.now()}`;
            const meeting = await md.GetEntityObject<MJMeetingEntity>('MJ: Meetings', ctx.User);
            meeting.NewRecord();
            meeting.Title = `RD12 Meeting Fixture ${TAG}`;
            meeting.RoomName = meetingRoom;
            meeting.HostUserID = ctx.User.ID;
            meeting.Status = 'Scheduled';
            Assert(await meeting.Save(), `Meeting save failed: ${meeting.LatestResult?.CompleteMessage}`);

            let participant: MJMeetingParticipantEntity | undefined;
            try {
                // Host is authorized
                const hostAuth = await authService.AuthorizeRoomAccess(meetingRoom, ctx.User, ctx.Provider);
                AssertEqual(hostAuth.Authorized, true, 'Meeting host must be authorized');

                // Stranger (not participant) is refused
                const strangerAuth = await authService.AuthorizeRoomAccess(meetingRoom, secondaryUser, ctx.Provider);
                AssertEqual(strangerAuth.Authorized, false, 'Non-participant stranger must be refused');

                // Add secondary user as Invited participant
                participant = await md.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', ctx.User);
                participant.NewRecord();
                participant.MeetingID = meeting.ID;
                participant.UserID = secondaryUser.ID;
                participant.Role = 'Attendee';
                participant.InviteStatus = 'Invited';
                Assert(await participant.Save(), `Participant save failed: ${participant.LatestResult?.CompleteMessage}`);

                // Invited participant is authorized
                const invitedAuth = await authService.AuthorizeRoomAccess(meetingRoom, secondaryUser, ctx.Provider);
                AssertEqual(invitedAuth.Authorized, true, 'Invited participant must be authorized');

                // Declined participant is refused
                participant.InviteStatus = 'Declined';
                Assert(await participant.Save(), `Participant update failed: ${participant.LatestResult?.CompleteMessage}`);
                const declinedAuth = await authService.AuthorizeRoomAccess(meetingRoom, secondaryUser, ctx.Provider);
                AssertEqual(declinedAuth.Authorized, false, 'Declined participant must be refused');

                // Cancelled meeting refuses even the host
                meeting.Status = 'Cancelled';
                Assert(await meeting.Save(), `Meeting cancellation failed: ${meeting.LatestResult?.CompleteMessage}`);
                const cancelledAuth = await authService.AuthorizeRoomAccess(meetingRoom, ctx.User, ctx.Provider);
                AssertEqual(cancelledAuth.Authorized, false, 'Cancelled meeting must refuse host access');
            } finally {
                if (ctx.Pool) {
                    const s = ctx.Schema ?? '__mj';
                    if (participant?.IsSaved) {
                        await ctx.Pool.request().query(`DELETE FROM [${s}].[MeetingParticipant] WHERE ID = '${participant.ID}'`).catch(() => undefined);
                    }
                    if (meeting.IsSaved) {
                        await ctx.Pool.request().query(`DELETE FROM [${s}].[Meeting] WHERE ID = '${meeting.ID}'`).catch(() => undefined);
                    }
                } else {
                    if (participant?.IsSaved) await participant.Delete().catch(() => undefined);
                    if (meeting.IsSaved) await meeting.Delete().catch(() => undefined);
                }
            }
            console.log('      → room authorization rules (host, invited, declined, cancelled, ad-hoc) hold');
        }
    },
    {
        Id: 'realtime-deterministic.RD13',
        Name: "RD13: a voiced agent's persona with a face on the session's vendor becomes the session's avatar request once the agent's video setting or an authorized runtime override turns video on; with video off and no enabled override, none (an avatarId-only pick hears video-off); on a phone call, none (phone); in an app that shows no agent video, none (host); without the face, no-binding (run-scoped key, no network)",
        Fn: async (ctx): Promise<void> => {
            await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
            const deployment = findAvatarFixtureAnchors(AIEngineBase.Instance);
            if (typeof deployment === 'string') {
                SkipCheck(deployment);
            }
            const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
            const fixture: AvatarFixture = { Check: 'RD13', Rows: [], AvatarID: `mj-it-avatar-${stamp}`, Voice: `mj-it-voice-${stamp}`, PersonaName: `mj-it-rd13-persona-${stamp} ${TAG}` };
            try {
                const anchors = await createAvatarFixture(ctx, deployment, fixture, false);
                await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider); // the engine reads the fixture rows now, not after its debounce
                const service = new RealtimeClientSessionService();
                await assertAgentVideoOffAsksForNone(ctx, service, anchors, fixture);
                await setVoicedAgentVideo(ctx, fixture, true); // as a deployment turns it on: the voiced agent's own setting
                assertAvatarResolved(await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors), ctx.User, ctx.Provider), anchors, fixture);
                await assertPhoneCallAsksForNone(ctx, service, anchors, fixture);
                await assertNoAgentVideoAsksForNone(ctx, service, anchors, fixture);
                await assertNoBindingReason(ctx, service, anchors, fixture);
            } finally {
                await deleteAvatarFixture(fixture);
                await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider).catch(() => undefined);
            }
            console.log(`      → a tagged voiced agent (the type of '${deployment.Target.Name}') asks for its persona's face on ${deployment.VendorRow.DriverClass} (${deployment.Model.Name}) once its video setting is on, and none with it off, on a phone call, or in an app without agent video; fixture removed`);
        }
    },
    {
        Id: 'realtime-deterministic.RD14',
        Name: 'RD14: every Active realtime vendor DriverClass resolves to a BaseRealtimeModel in the ClassFactory (no missing registration)',
        Fn: async (ctx): Promise<void> => {
            await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
            const rows = realtimeVendorRows(AIEngineBase.Instance).flatMap(({ Model, Rows }) => Rows.map((row) => ({ Model, Row: row })));
            if (rows.length === 0) {
                SkipCheck('no Active realtime model has an Active vendor row with a DriverClass');
            }
            const checked = rows.filter(({ Row }) => !RD14_NOT_IN_THIS_PROCESS.has(Row.DriverClass!.trim()));
            const unresolved = checked.filter(({ Row }) => !resolvesRealtimeDriver(Row.DriverClass!)).map(({ Model, Row }) => `${Model.Name} → ${Row.DriverClass}`);
            AssertEqual(unresolved.length, 0, `RD14: ${unresolved.length} realtime vendor DriverClass(es) resolve to no BaseRealtimeModel registration: ${unresolved.join('; ')}`);
            const skipped = rows.length - checked.length;
            console.log(`      → ${checked.length} realtime vendor DriverClass(es) resolve${skipped > 0 ? `; ${skipped} not loaded in this process (see RD14_NOT_IN_THIS_PROCESS)` : ''}`);
        }
    },
    {
        Id: 'realtime-deterministic.RD15',
        Name: "RD15: a bridged session's usage, what it reports while closing included, lands on its co-agent prompt run before finalize prices it; usage after close is not stored",
        Fn: async (ctx): Promise<void> => {
            await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
            await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
            const fixture = findBridgedUsageFixture();
            if (!fixture) {
                SkipCheck('no Active Realtime co-agent with a system prompt, '
                    + 'or no Realtime model-vendor row, in this deployment');
            }
            const cleanup: string[] = [];
            try {
                await runBridgedUsageScenario(ctx, fixture, cleanup);
            } finally {
                await DeepDeleteRunTrees(ctx.Provider, ctx.User, cleanup);
            }
            const priced = !fixture.Priced || !serverInvariantsActive(ctx.Provider.ProviderType, 'MJ: AI Prompt Runs') ? ' (cost not asserted)'
                : fixture.VideoPrice === undefined ? ' (no avatar video price: video line not asserted)'
                : `, the video on its own line at the ${fixture.VideoPrice.Unit} price`;
            console.log(`      → usage stored on the co-agent prompt run, priced at finalize${priced}; runs removed`);
        }
    },
    {
        Id: 'realtime-deterministic.RD16',
        Name: "RD16: a co-agent prompt run's avatar video is priced at finalize (Gemini 3.8 Live × Vertex AI): Cost = token line + video line, CostLines written",
        Fn: async (ctx): Promise<void> => {
            await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
            const anchors = await findAvatarPricingAnchors(AIEngineBase.Instance, ctx.User);
            if (typeof anchors === 'string') {
                SkipCheck(anchors);
            }
            const service = new RealtimeClientSessionService();
            let runID: string | undefined;
            try {
                runID = (await createAvatarPricingRun(anchors, ctx.User)).ID;
                Assert(await service.AccumulatePromptRunUsage(runID, RD16_INPUT_TOKENS, RD16_OUTPUT_TOKENS, ctx.User, ctx.Provider, RD16_USAGE), 'RD16: the usage write failed');
                await service.FinalizeCoAgentRun(null, runID, ctx.User, ctx.Provider, true, null);
                const run = await new Metadata().GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User); // global-provider-ok: integration test script — single-provider process by design
                Assert(await run.Load(runID), `RD16: could not reload the fixture prompt run ${runID}`);
                const expected = expectedAvatarRunCost(anchors, AIEngineBase.Instance);
                assertAvatarRunPriced(run, anchors, expected);
                console.log(`      → Cost ${run.Cost} ${run.CostCurrency} = ${expected.Tokens} (tokens) + ${expected.Video} (60 s of avatar video); fixture removed`);
            } finally {
                if (runID) {
                    const fixture = await new Metadata().GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User); // global-provider-ok: integration test script — single-provider process by design
                    if (await fixture.Load(runID)) {
                        await fixture.Delete().catch(() => undefined);
                    }
                }
            }
        }
    },
    {
        Id: 'realtime-deterministic.RD17',
        Name: "RD17: the LiveKit bridge provider lets an agent's bot publish video, and its native room module answers the meeting-avatar probe",
        Fn: async (ctx): Promise<void> => {
            const entityName = 'MJ: AI Bridge Providers';
            if (!new Metadata().EntityByName(entityName)) { // global-provider-ok: integration test script — single-provider process by design
                SkipCheck(`entity '${entityName}' not in metadata (bridge stack not installed)`);
            }
            const result = await new RunView().RunView<MJAIBridgeProviderEntity>(
                { EntityName: entityName, ExtraFilter: `DriverClass='${LIVEKIT_BRIDGE_DRIVER_CLASS}' AND Status='Active'`, ResultType: 'entity_object' },
                ctx.User,
            );
            Assert(result.Success, `RD17: loading the LiveKit bridge provider failed: ${result.ErrorMessage}`);
            const provider = result.Results?.[0];
            if (!provider) {
                SkipCheck(`no Active '${LIVEKIT_BRIDGE_DRIVER_CLASS}' provider seeded`);
            }
            AssertEqual(provider.SupportedFeaturesObject?.VideoOut, true,
                "RD17: the LiveKit provider must allow VideoOut: an agent's avatar is published on video-out, and the bridge drops it otherwise");

            const support = await LiveKitAgentRoomCoordinator.Instance.DescribeAvatarVideo();
            const known = support.Supported === true || support.Reason === 'decoder-missing' || support.Reason === 'bridged';
            Assert(known, `RD17: the avatar probe answered with an unknown shape: ${JSON.stringify(support)}`);
            console.log(`      → video out allowed; meeting avatars on this host: ${support.Supported === true ? 'can be published' : `audio only (${support.Reason}${support.Detail ? `: ${support.Detail}` : ''})`}`);
        }
    },
    {
        Id: 'realtime-deterministic.RD18',
        Name: "RD18: an avatar shows only when the model's Video/Output modality row and its endpoint allow it: Gemini 3.8 Live × Vertex AI asks for one; a tagged model on the same endpoint whose row has IsSupported=false asks for none (endpoint); without the row, the endpoint decides (run-scoped key, no network)",
        Fn: async (ctx): Promise<void> => {
            await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
            const deployment = findModalitiesGateAnchors(AIEngineBase.Instance);
            if (typeof deployment === 'string') {
                SkipCheck(deployment);
            }
            const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
            const fixture: AvatarFixture = { Check: 'RD18', Rows: [], AvatarID: `mj-it-avatar-${stamp}`, Voice: `mj-it-voice-${stamp}`, PersonaName: `mj-it-rd18-persona-${stamp} ${TAG}` };
            try {
                const anchors = await createAvatarFixture(ctx, deployment, fixture, true); // the voiced agent's own video setting is on
                const gated = await createVideoOffModel(ctx, anchors, fixture);
                await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider); // the engine reads the fixture rows now, not after its debounce
                const service = new RealtimeClientSessionService();
                assertGateOpen(await service.PrepareRealtimeSessionParams(avatarPrepInput(anchors), ctx.User, ctx.Provider), anchors, fixture);
                assertGateClosedByRow(await service.PrepareRealtimeSessionParams(avatarPrepInput(onGatedModel(anchors, gated)), ctx.User, ctx.Provider), gated);
                await assertNoRowLeavesItToTheEndpoint(ctx, service, anchors, fixture, gated);
            } finally {
                await deleteAvatarFixture(fixture);
                await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider).catch(() => undefined);
            }
            console.log(`      → ${deployment.Model.Name} on ${deployment.VendorRow.DriverClass} asks for the face; a tagged model there with IsSupported=false asks for none (endpoint), and with no row asks again; fixture removed`);
        }
    },
    {
        Id: 'realtime-deterministic.RD19',
        Name: 'RD19: a stale session save from an app subclass leaves the recording ledger alone (#6010)',
        Fn: async (ctx): Promise<void> => {
            if (!(ctx.Provider instanceof DatabaseProviderBase)) {
                SkipCheck('the recording ledger needs a server-side database provider');
            }
            const provider = ctx.Provider;
            const session = await buildSessionFixture(ctx.User);
            if (!session) {
                SkipCheck('no MJ: AI Agents row available to anchor a session fixture');
            }
            try {
                // 1. A recorded session whose terminal has not landed yet: no expected count, no captured samples.
                session.RecordingStartedAt = new Date();
                Assert(await session.Save(), `session fixture save failed: ${session.LatestResult?.CompleteMessage}`);

                await withAppOwnedSessionClass(async () => {
                    // 2. Load the row the way SessionManager.CloseSession does; the factory hands out the app's class.
                    const stale = await provider.GetEntityObject<MJAIAgentSessionEntity>(SESSION_ENTITY, ctx.User);
                    Assert(await stale.Load(session.ID), 'the session fixture loads');
                    Assert(stale instanceof AppOwnedSessionEntity, 'the app subclass won the factory');

                    // 3. The tail shard lands: the terminal is stamped through the ledger proc, as the shard handler does.
                    await new SqlRealtimeRecordingLedger(provider, ctx.User).StampTerminal(session.ID, 12, 2_823_296);

                    // 4. The close saves the stale copy.
                    stale.Status = 'Closed';
                    stale.ClosedAt = new Date();
                    stale.CloseReason = 'Explicit';
                    Assert(await stale.Save(), `close save failed: ${stale.LatestResult?.CompleteMessage}`);
                });

                // 5. The ledger still holds what the proc wrote, and the close itself was written.
                const fresh = await loadFresh<MJAIAgentSessionEntity>(SESSION_ENTITY, session.ID, ctx.User);
                Assert(!!fresh, 'the session fixture did not read back');
                AssertEqual(fresh!.RecordingExpectedShards, 12, 'expected shards survive the close');
                // Number(): the SQL Server driver returns a BIGINT column as a string.
                AssertEqual(Number(fresh!.RecordingCapturedSamples), 2_823_296, 'captured samples survive the close');
                AssertEqual(fresh!.RecordingStatus, 'Pending', 'recording status survives the close');
                AssertEqual(fresh!.Status, 'Closed', 'the close itself was written');
            } finally {
                if (session.IsSaved) {
                    await session.Delete().catch(() => undefined);
                }
            }
            console.log('      → a stale close saved through an app-owned session class kept the terminal stamp; fixture removed');
        }
    },
    {
        Id: 'realtime-deterministic.RD20',
        Name: "RD20: soft-deleting a conversation leaves an attached agent session's ConversationID intact, while deleting a parent AIAgentRun cascades through spUpdateAIAgentRun to clear ParentRunID (#6010)",
        Fn: async (ctx): Promise<void> => {
            const session = await buildSessionFixture(ctx.User);
            if (!session) {
                SkipCheck('no MJ: AI Agents row available to anchor a session fixture');
            }
            const conversation = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
            conversation.NewRecord();
            conversation.UserID = ctx.User.ID;
            conversation.Name = `rd20 ${TAG}`;

            const parentRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
            const childRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
            try {
                // Part A: True soft-delete on MJ: Conversations (DeleteType = 'Soft', CascadeDeletes = false)
                // hides the conversation from reads while preserving the agent session's ConversationID intact.
                Assert(await conversation.Save(), `conversation fixture save failed: ${conversation.LatestResult?.CompleteMessage}`);
                const conversationId = conversation.ID;
                session.ConversationID = conversationId;
                Assert(await session.Save(), `session fixture save failed: ${session.LatestResult?.CompleteMessage}`);

                Assert(await conversation.Delete(), `conversation soft-delete failed: ${conversation.LatestResult?.CompleteMessage}`);

                const deletedConvRead = await loadFresh<MJConversationEntity>('MJ: Conversations', conversationId, ctx.User);
                Assert(!deletedConvRead, 'soft-deleted conversation is hidden from vwConversations reads');

                const fresh = await loadFresh<MJAIAgentSessionEntity>(SESSION_ENTITY, session.ID, ctx.User);
                Assert(!!fresh, 'the session fixture did not read back');
                Assert(
                    UUIDsEqual(fresh!.ConversationID, conversationId),
                    `the session's ConversationID must stay intact on soft-delete (expected ${conversationId}, got ${fresh!.ConversationID})`
                );

                // Part B (#6010 guard): Exercise a generated Hard-delete cascade with a nullable FK
                // (spDeleteAIAgentRun -> spUpdateAIAgentRun clearing ParentRunID) so any parameter
                // mismatch between generated spDelete* and spUpdate* procs is still caught.
                parentRun.NewRecord();
                parentRun.AgentID = session.AgentID;
                parentRun.UserID = ctx.User.ID;
                parentRun.Status = 'Completed';
                parentRun.StartedAt = new Date();
                parentRun.RunName = `rd20 parent run ${TAG}`;
                Assert(await parentRun.Save(), `parent run fixture save failed: ${parentRun.LatestResult?.CompleteMessage}`);

                childRun.NewRecord();
                childRun.AgentID = session.AgentID;
                childRun.UserID = ctx.User.ID;
                childRun.ParentRunID = parentRun.ID;
                childRun.Status = 'Completed';
                childRun.StartedAt = new Date();
                childRun.RunName = `rd20 child run ${TAG}`;
                Assert(await childRun.Save(), `child run fixture save failed: ${childRun.LatestResult?.CompleteMessage}`);
                const childRunId = childRun.ID;

                Assert(await parentRun.Delete(), `parent run cascade delete failed: ${parentRun.LatestResult?.CompleteMessage}`);

                const freshChild = await loadFresh<MJAIAgentRunEntity>('MJ: AI Agent Runs', childRunId, ctx.User);
                Assert(!!freshChild, 'the child run fixture did not read back after parent run delete');
                AssertEqual(freshChild!.ParentRunID, null, "the child run's ParentRunID was cleared by spDeleteAIAgentRun's cascade");
            } finally {
                if (childRun.IsSaved) {
                    await childRun.Delete().catch(() => undefined);
                }
                if (parentRun.IsSaved) {
                    await parentRun.Delete().catch(() => undefined);
                }
                if (session.IsSaved) {
                    await session.Delete().catch(() => undefined);
                }
                if (conversation.IsSaved) {
                    await conversation.Delete().catch(() => undefined);
                }
            }
            console.log('      → conversation soft-delete preserved session ConversationID and parent run delete cascaded ParentRunID = NULL (#6010); fixtures removed');
        }
    },
    {
        Id: 'realtime-deterministic.RD21',
        Name: 'RD21: realtime & desktop-control prompts exist in metadata, render all Nunjucks branches cleanly, and omit ControlDesktop by default',
        Fn: async (ctx): Promise<void> => {
            await AIEngine.Instance.Config(false, ctx.User);

            const requiredPromptNames = [
                IDENTITY_FRAMING_PROMPT_NAME,
                INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME,
                DESKTOP_CONTROL_NOTE_PROMPT_NAME,
                DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME,
            ];
            const missing = requiredPromptNames.filter((name) => ResolveRealtimePromptTemplate(name) === null);
            if (missing.length === requiredPromptNames.length) {
                SkipCheck('realtime & desktop-control prompt metadata has not been synced to this database');
            }
            Assert(missing.length === 0, `expected all realtime & desktop-control prompts to be synced and Active; missing: ${missing.join(', ')}`);

            // Identity framing renders from metadata across direct-tools & colleagues branches with no leaked template tokens
            const identityDefault = RenderIdentityFramingFromMetadata({
                TargetName: 'Test Agent',
                InvokeTargetAgentToolName: 'invoke-target-agent',
                HasDirectTools: false,
                Colleagues: [],
                InteractiveSurfaceClause: '',
            });
            Assert(identityDefault !== null && identityDefault.includes('FIRST PERSON as Test Agent'), 'identity framing did not render from metadata');
            Assert(!identityDefault!.includes('{{') && !identityDefault!.includes('{%'), 'identity framing leaked unrendered Nunjucks tokens');
            Assert(identityDefault === BuildRealtimeAgentFraming('Test Agent', '', [], false), 'BuildRealtimeAgentFraming diverged from metadata template');

            const identityWithToolsAndColleagues = BuildRealtimeAgentFraming(
                'Test Agent',
                '',
                [{ name: 'Analyst', description: 'runs analytics', disclosure: 'mention' }],
                true
            );
            Assert(identityWithToolsAndColleagues.includes('directly-available tools'), 'hasDirectTools branch missing');
            Assert(identityWithToolsAndColleagues.includes('"Analyst" — runs analytics'), 'colleagues branch missing');
            Assert(!identityWithToolsAndColleagues.includes('{{') && !identityWithToolsAndColleagues.includes('{%'), 'identity framing leaked template tokens');

            // Interactive surface & app-control guidance omit ControlDesktop by default and include it only when opted in
            const contextToolOnly = [{ Name: 'ContextTool', Description: 'ctx', ParametersSchema: {} }];
            const surfaceDefault = RenderInteractiveSurfaceFramingFromMetadata({
                InvokeTargetAgentToolName: 'invoke-target-agent',
                HasOtherSurfaces: false,
                HasContextTool: true,
                SupportsDesktopControl: false,
                AppControlOnly: false,
            });
            Assert(surfaceDefault !== null && !surfaceDefault.includes('ControlDesktop'), 'default interactive surface framing must omit ControlDesktop');
            Assert(!surfaceDefault!.includes('{{') && !surfaceDefault!.includes('{%'), 'surface framing leaked Nunjucks tokens');
            Assert(surfaceDefault === BuildInteractiveSurfaceFraming(contextToolOnly, false), 'BuildInteractiveSurfaceFraming(false) diverged from metadata');
            Assert(!BuildRealtimeAppControlGuidance(false).includes('ControlDesktop'), 'BuildRealtimeAppControlGuidance(false) must omit ControlDesktop');

            const surfaceDesktop = BuildInteractiveSurfaceFraming(contextToolOnly, true);
            Assert(surfaceDesktop.includes('ControlDesktop') && surfaceDesktop.includes('run_goal'), 'BuildInteractiveSurfaceFraming(true) must include ControlDesktop');
            Assert(BuildRealtimeAppControlGuidance(true).includes('ControlDesktop'), 'BuildRealtimeAppControlGuidance(true) must include ControlDesktop');

            // Desktop-control session note resolves cleanly
            const desktopNote = ResolveDesktopControlNoteTemplate();
            Assert(desktopNote !== null && desktopNote.includes('ControlDesktop') && desktopNote.includes('run_goal'), 'desktop control note did not resolve cleanly');

            // Desktop Control - Vision Planner prompt carries JSON response format and active model bindings
            const plannerPrompt = (AIEngine.Instance.Prompts ?? []).find(
                (p) => p.Name?.trim().toLowerCase() === DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME.toLowerCase() && p.Status === 'Active'
            );
            Assert(!!plannerPrompt, `${DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME} prompt not found in AIEngine`);
            AssertEqual(plannerPrompt!.ResponseFormat, 'JSON', 'vision planner prompt must use ResponseFormat JSON');
            const plannerBindings = (AIEngine.Instance.PromptModels ?? []).filter(
                (pm) => UUIDsEqual(pm.PromptID, plannerPrompt!.ID) && pm.Status === 'Active'
            );
            Assert(plannerBindings.length >= 1, 'vision planner prompt must have at least one active MJ: AI Prompt Models binding');

            console.log(`      → verified all 4 realtime/desktop-control prompts, Nunjucks branches, ControlDesktop opt-in gating, and ${plannerBindings.length} vision-planner model binding(s)`);
        }
    }
];

for (const check of RealtimeDeterministicChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

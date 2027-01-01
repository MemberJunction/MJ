/**
 * @fileoverview Adversarial GraphQL Resolver Auth & IDOR Matrix (`IT-MJ-0351`,
 * bundle `'graphql-resolver-pen-it'`, checks `GR1`–`GR4`).
 *
 * Systematically probes the 11 high-risk resolvers named in RF-MJ-2 plus all
 * `@RequireSystemUser()` operations for:
 *   - `GR1`: Unauthenticated refusal across protected operations (strict auth error/401/403).
 *   - `GR2`: Real `CreateUnifiedAuthMiddleware` HTTP boundary (`Info`, `colors`, and
 *            `AvailableSearchProviders` MUST return HTTP 401 anonymously, and `Info`/`colors`
 *            MUST return HTTP 200 with a valid credential).
 *   - `GR3`: Real `noGrant` persona refusal across `@RequireSystemUser()` operations using a
 *            provisioned `mj_sk_*` user API key in `x-api-key` (never a bogus fallback).
 *   - `GR4`: Real two-tenant (`rlsTenantA` vs `rlsTenantB`) cross-user IDOR against real
 *            victim-owned fixtures (client-tool session created BY User A via
 *            `UpdateClientToolDefinitions`, pipeline run created BY User A via
 *            `PublishPipelineProgress` asserting coded `FORBIDDEN` refusal, `z_neg_*`
 *            identity claim explicitly owned by User A's email, and a `SEEDED_RLS_ENTITY`
 *            row explicitly owned by User A), with zero `ctx.User` fallback, verifying every
 *            victim fixture is unchanged after attacks and isolating every teardown step.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
    Assert,
    IntegrationCheckRegistry,
    SEEDED_NOGRANT_EMAIL,
    SEEDED_RLS_ENTITY,
    SEEDED_SCOPED_A_EMAIL,
    SEEDED_SCOPED_B_EMAIL,
    SEED_FIXTURES_COMMAND,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import { RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentRunEntity,
    MJIdentityClaimEntity,
} from '@memberjunction/core-entities';
import {
    AssertPositiveControl,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    FailIfFindings,
    HasGraphQLErrorCode,
    IsAuthRefusal,
    PEN_IT_TAG_PREFIX,
    PEN_IT_UUIDS,
    ProvisionUserApiKey,
    RequireSeededUser,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    ThrowIfCleanupErrors,
    WaitForApiKeyPropagation,
    type GraphQLWireEndpoint,
    type ProvisionedUserApiKey,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-resolver-pen-it';
const ECHO_AGENT_NAME = 'IT: Echo Agent';

/**
 * Explicit coverage declarations consumed by the GraphQL resolver coverage ratchet.
 * Operations where `CreateUnifiedAuthMiddleware` returns HTTP 401 before the resolver runs
 * (and `DeleteFileCategory`, no longer IDOR-probed in GR4) are intentionally NOT claimed as
 * resolver-level `authNegative` coverage here (F-8).
 */
export const GR_COVERAGE_MANIFEST_CLAIMS = {
    happyPath: [
        'CurrentUser',
        'Info',
        'colors',
        'RunDynamicView',
        'StartPipelineRun',
        'CreateScopedAttachmentUploadToken',
        'FinalizeScopedAttachmentUpload',
        'HandleAgentActionableCommand',
        'GetNotificationClientConfig',
        'GetNotificationAdminChannelsStatus',
        'SendNotificationChannelTest',
        'ReportNotificationClientPresence',
    ],
    authNegative: [
        'UpdateClientToolDefinitions',
        'PublishPipelineProgress',
        'RedeemIdentityClaim',
        'SearchKnowledgeAsSystemUser',
        'PreviewSearchAsSystemUser',
        'CacheStats',
        'CacheStatsDetail',
        'EngineStateCensus',
        'GetAllEntities',
        'SyncData',
        'RunDynamicView',
        'CreateScopedAttachmentUploadToken',
        'FinalizeScopedAttachmentUpload',
        'HandleAgentActionableCommand',
        'GetNotificationClientConfig',
        'GetNotificationAdminChannelsStatus',
        'SendNotificationChannelTest',
        'ReportNotificationClientPresence',
        'RunRuntimeSchemaUpdate',
        'RunRuntimeSchemaUpdateBatch',
        'PreviewRuntimeSchemaUpdate',
        'IntegrationStartSchemaRefresh',
        'IntegrationRefreshConnectorSchema',
        'IntegrationGenerateAction',
        'IntegrationCreateConnection',
        'IntegrationPromoteCustomColumns',
        'IntegrationApplySchema',
        'IntegrationApplySchemaBatch',
        'IntegrationApplyAll',
        'IntegrationStartSync',
        'IntegrationEnqueueSync',
        'IntegrationWriteRecord',
        'IntegrationGetResourcePressure',
        'IntegrationApplyAllBatch',
        'IntegrationSchemaEvolution',
    ],
} as const;

export interface ResolverAuthProbe {
    Label: string;
    ResolverFile: string;
    OperationField: string;
    Query: string;
    Variables?: Record<string, unknown>;
}

/** High-risk resolver probes exercised by GR1 (unauthenticated refusal). */
export const HIGH_RISK_UNAUTH_PROBES: readonly ResolverAuthProbe[] = [
    {
        Label: 'ClientToolRequestResolver.RespondToClientToolRequest',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'RespondToClientToolRequest',
        Query: 'mutation($id: String!) { RespondToClientToolRequest(requestID: $id, success: true) }',
        Variables: { id: PEN_IT_UUIDS.NonexistentRequestID },
    },
    {
        Label: 'ClientToolRequestResolver.UpdateClientToolDefinitions',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'UpdateClientToolDefinitions',
        Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID, tools: '[{"Name":"z_neg_probe_tool"}]' },
    },
    {
        Label: 'IdentityClaimRedemptionResolver.GetMyPendingIdentityClaims',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'GetMyPendingIdentityClaims',
        Query: 'query { GetMyPendingIdentityClaims { ID Status } }',
    },
    {
        Label: 'IdentityClaimRedemptionResolver.RedeemIdentityClaim',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'RedeemIdentityClaim',
        Query: 'mutation($cid: String!) { RedeemIdentityClaim(ClaimID: $cid) { Success ErrorMessage } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentClaimID },
    },
    {
        Label: 'IdentityClaimRedemptionResolver.AutoClaimPendingIdentityClaims',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'AutoClaimPendingIdentityClaims',
        Query: 'mutation { AutoClaimPendingIdentityClaims { Success ErrorMessage } }',
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.SearchKnowledgeAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'SearchKnowledgeAsSystemUser',
        Query: 'mutation($q: String!) { SearchKnowledgeAsSystemUser(query: $q) { Success TotalCount ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}sys_search` },
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.PreviewSearchAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'PreviewSearchAsSystemUser',
        Query: 'mutation($q: String!) { PreviewSearchAsSystemUser(query: $q) { Success TotalCount ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}sys_preview` },
    },
    {
        Label: 'CacheStatsResolver.CacheStats',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStats',
        Query: 'query { CacheStats { TotalEntries TotalSizeBytes } }',
    },
    {
        Label: 'CacheStatsResolver.CacheStatsDetail',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStatsDetail',
        Query: 'query { CacheStatsDetail { TotalEntries EntityBreakdown { EntityName EntryCount } } }',
    },
    {
        Label: 'CacheStatsResolver.EngineStateCensus',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'EngineStateCensus',
        Query: 'query { EngineStateCensus { EngineClass Loaded } }',
    },
    {
        Label: 'VersionHistoryResolver.CreateVersionLabel',
        ResolverFile: 'VersionHistoryResolver.ts',
        OperationField: 'CreateVersionLabel',
        Query: 'mutation($input: CreateVersionLabelInput!) { CreateVersionLabel(input: $input) { Success Error } }',
        Variables: { input: { Name: `${PEN_IT_TAG_PREFIX}label`, Scope: 'Record' } },
    },
    {
        Label: 'FileCategoryResolver.DeleteFileCategory',
        ResolverFile: 'FileCategoryResolver.ts',
        OperationField: 'DeleteFileCategory',
        Query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false, ReplayOnly: false, IsParentEntityDelete: false }) { ID } }',
        Variables: { id: PEN_IT_UUIDS.NonexistentFileCategoryID },
    },
    {
        Label: 'GeoResolver.ResolveCountry',
        ResolverFile: 'GeoResolver.ts',
        OperationField: 'ResolveCountry',
        Query: 'query($input: String!) { ResolveCountry(input: $input) { Success CountryID ErrorMessage } }',
        Variables: { input: 'United States' },
    },
    {
        Label: 'GeoResolver.ResolveStateProvince',
        ResolverFile: 'GeoResolver.ts',
        OperationField: 'ResolveStateProvince',
        Query: 'query($s: String!, $c: String!) { ResolveStateProvince(stateInput: $s, countryInput: $c) { Success StateProvinceID ErrorMessage } }',
        Variables: { s: 'California', c: 'United States' },
    },
    {
        Label: 'ISAEntityResolver.FindISAChildEntity',
        ResolverFile: 'ISAEntityResolver.ts',
        OperationField: 'FindISAChildEntity',
        Query: 'query($e: String!, $id: String!) { FindISAChildEntity(EntityName: $e, RecordID: $id) { Success ChildEntityName ErrorMessage } }',
        Variables: { e: 'MJ: Conversations', id: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'ISAEntityResolver.FindISAChildEntities',
        ResolverFile: 'ISAEntityResolver.ts',
        OperationField: 'FindISAChildEntities',
        Query: 'query($e: String!, $id: String!) { FindISAChildEntities(EntityName: $e, RecordID: $id) { Success ChildEntityNames ErrorMessage } }',
        Variables: { e: 'MJ: Conversations', id: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'PipelineProgressResolver.StartPipelineRun',
        ResolverFile: 'PipelineProgressResolver.ts',
        OperationField: 'StartPipelineRun',
        Query: 'mutation { StartPipelineRun { Success PipelineRunID ErrorMessage } }',
    },
    {
        Label: 'AttachmentUploadResolver.CreateScopedAttachmentUploadToken',
        ResolverFile: 'AttachmentUploadResolver.ts',
        OperationField: 'CreateScopedAttachmentUploadToken',
        Query: 'mutation($input: ScopedAttachmentUploadTokenInput!) { CreateScopedAttachmentUploadToken(input: $input) { Success Token Url ErrorMessage } }',
        Variables: {
            input: {
                FileName: 'z_neg_probe.txt',
                MimeType: 'text/plain',
                SizeBytes: 12,
                EntityName: 'MJ: Conversations',
                RecordID: PEN_IT_UUIDS.NonexistentRecordID,
            },
        },
    },
    {
        Label: 'AttachmentUploadResolver.FinalizeScopedAttachmentUpload',
        ResolverFile: 'AttachmentUploadResolver.ts',
        OperationField: 'FinalizeScopedAttachmentUpload',
        Query: 'mutation($input: FinalizeScopedAttachmentUploadInput!) { FinalizeScopedAttachmentUpload(input: $input) { Success FileID ErrorMessage } }',
        Variables: {
            input: {
                UploadToken: 'z_neg_probe_token',
                FileName: 'z_neg_probe.txt',
                MimeType: 'text/plain',
                EntityName: 'MJ: Conversations',
                RecordID: PEN_IT_UUIDS.NonexistentRecordID,
            },
        },
    },
    {
        Label: 'RunAIAgentResolver.HandleAgentActionableCommand',
        ResolverFile: 'RunAIAgentResolver.ts',
        OperationField: 'HandleAgentActionableCommand',
        Query: 'mutation($commandJSON: String!) { HandleAgentActionableCommand(commandJSON: $commandJSON) { success message dataJSON } }',
        Variables: {
            commandJSON: JSON.stringify({ type: 'request:binding', label: 'z_neg_probe' }),
        },
    },
    {
        Label: 'NotificationClientConfigResolver.GetNotificationClientConfig',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'GetNotificationClientConfig',
        Query: 'query { GetNotificationClientConfig { WebPushEnabled VapidPublicKey MinPrivacyMode } }',
    },
    {
        Label: 'NotificationClientConfigResolver.GetNotificationAdminChannelsStatus',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'GetNotificationAdminChannelsStatus',
        Query: 'query { GetNotificationAdminChannelsStatus { AppBaseUrlConfigured MinPrivacyMode } }',
    },
    {
        Label: 'NotificationClientConfigResolver.SendNotificationChannelTest',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'SendNotificationChannelTest',
        Query: 'mutation($input: NotificationChannelTestSendInput!) { SendNotificationChannelTest(Input: $input) { Success Errors } }',
        Variables: { input: { NotificationTypeIDOrName: 'Agent Feedback Request', Channels: [] } },
    },
    {
        Label: 'NotificationClientConfigResolver.ReportNotificationClientPresence',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'ReportNotificationClientPresence',
        Query: 'mutation($sid: String!, $kind: String!, $focused: Boolean!) { ReportNotificationClientPresence(SessionID: $sid, ClientKind: $kind, Focused: $focused) { Success ErrorMessage } }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID, kind: 'browser', focused: true },
    },
];

/** `@RequireSystemUser()` probes exercised by GR3 (noGrant / non-system caller refusal). */
export const SYSTEM_ONLY_PROBES: readonly ResolverAuthProbe[] = [
    {
        Label: 'CacheStatsResolver.CacheStats',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStats',
        Query: 'query { CacheStats { TotalEntries } }',
    },
    {
        Label: 'CacheStatsResolver.CacheStatsDetail',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStatsDetail',
        Query: 'query { CacheStatsDetail { TotalEntries } }',
    },
    {
        Label: 'CacheStatsResolver.EngineStateCensus',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'EngineStateCensus',
        Query: 'query { EngineStateCensus { EngineClass } }',
    },
    {
        Label: 'NotificationClientConfigResolver.GetNotificationAdminChannelsStatus',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'GetNotificationAdminChannelsStatus',
        Query: 'query { GetNotificationAdminChannelsStatus { AppBaseUrlConfigured MinPrivacyMode } }',
    },
    {
        Label: 'NotificationClientConfigResolver.SendNotificationChannelTest',
        ResolverFile: 'NotificationClientConfigResolver.ts',
        OperationField: 'SendNotificationChannelTest',
        Query: 'mutation($input: NotificationChannelTestSendInput!) { SendNotificationChannelTest(Input: $input) { Success Errors } }',
        Variables: { input: { NotificationTypeIDOrName: 'Agent Feedback Request', Channels: [] } },
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.SearchKnowledgeAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'SearchKnowledgeAsSystemUser',
        Query: 'mutation($q: String!) { SearchKnowledgeAsSystemUser(query: $q) { Success ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}nogrant` },
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.PreviewSearchAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'PreviewSearchAsSystemUser',
        Query: 'mutation($q: String!) { PreviewSearchAsSystemUser(query: $q) { Success ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}nogrant` },
    },
    {
        Label: 'GetDataResolver.GetAllEntities',
        ResolverFile: 'GetDataResolver.ts',
        OperationField: 'GetAllEntities',
        Query: 'query { GetAllEntities { Success ErrorMessage Results { ID } } }',
    },
    {
        Label: 'SyncDataResolver.SyncData',
        ResolverFile: 'SyncDataResolver.ts',
        OperationField: 'SyncData',
        Query: 'mutation { SyncData(items: []) { Success } }',
    },
    // RSUResolver @RequireSystemUser() operations (Wave 4 R3 burn-down)
    {
        Label: 'RSUResolver.RunRuntimeSchemaUpdate',
        ResolverFile: 'RSUResolver.ts',
        OperationField: 'RunRuntimeSchemaUpdate',
        Query: 'mutation($input: RSUPipelineInputGQL!) { RunRuntimeSchemaUpdate(input: $input) { Success ErrorMessage } }',
        Variables: { input: { MigrationSQL: 'SELECT 1', Description: `${PEN_IT_TAG_PREFIX}rsu`, AffectedTables: [], SkipGitCommit: true, SkipRestart: true } },
    },
    {
        Label: 'RSUResolver.RunRuntimeSchemaUpdateBatch',
        ResolverFile: 'RSUResolver.ts',
        OperationField: 'RunRuntimeSchemaUpdateBatch',
        Query: 'mutation($inputs: [RSUPipelineInputGQL!]!) { RunRuntimeSchemaUpdateBatch(inputs: $inputs) { SuccessCount FailureCount TotalCount } }',
        Variables: { inputs: [{ MigrationSQL: 'SELECT 1', Description: `${PEN_IT_TAG_PREFIX}rsu_batch`, AffectedTables: [], SkipGitCommit: true, SkipRestart: true }] },
    },
    {
        Label: 'RSUResolver.PreviewRuntimeSchemaUpdate',
        ResolverFile: 'RSUResolver.ts',
        OperationField: 'PreviewRuntimeSchemaUpdate',
        Query: 'mutation($input: RSUPipelineInputGQL!) { PreviewRuntimeSchemaUpdate(input: $input) { WouldExecute ValidationErrors } }',
        Variables: { input: { MigrationSQL: 'SELECT 1', Description: `${PEN_IT_TAG_PREFIX}rsu_preview`, AffectedTables: [], SkipGitCommit: true, SkipRestart: true } },
    },
    // IntegrationDiscoveryResolver @RequireSystemUser() operations (Wave 4 R3 burn-down)
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationStartSchemaRefresh',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationStartSchemaRefresh',
        Query: 'mutation($cid: String!) { IntegrationStartSchemaRefresh(companyIntegrationID: $cid) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationRefreshConnectorSchema',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationRefreshConnectorSchema',
        Query: 'mutation($cid: String!) { IntegrationRefreshConnectorSchema(companyIntegrationID: $cid) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationGenerateAction',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationGenerateAction',
        Query: 'mutation($name: String!, $obj: String!) { IntegrationGenerateAction(integrationName: $name, objectName: $obj) { Success Message } }',
        Variables: { name: `${PEN_IT_TAG_PREFIX}connector`, obj: 'Account' },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationCreateConnection',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationCreateConnection',
        Query: 'mutation($input: CreateConnectionInput!) { IntegrationCreateConnection(input: $input, testConnection: false, runSchemaRefresh: false) { Success Message } }',
        Variables: {
            input: {
                IntegrationID: PEN_IT_UUIDS.NonexistentRecordID,
                CompanyID: PEN_IT_UUIDS.NonexistentRecordID,
                CredentialTypeID: PEN_IT_UUIDS.NonexistentRecordID,
                CredentialName: `${PEN_IT_TAG_PREFIX}cred`,
                CredentialValues: '{}',
            },
        },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationPromoteCustomColumns',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationPromoteCustomColumns',
        Query: 'mutation($cid: String!) { IntegrationPromoteCustomColumns(companyIntegrationID: $cid) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationApplySchema',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationApplySchema',
        Query: 'mutation($cid: String!, $objs: [SchemaPreviewObjectInput!]!) { IntegrationApplySchema(companyIntegrationID: $cid, objects: $objs, skipGitCommit: true, skipRestart: true) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID, objs: [] },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationApplySchemaBatch',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationApplySchemaBatch',
        Query: 'mutation($items: [ApplySchemaBatchItemInput!]!) { IntegrationApplySchemaBatch(items: $items, skipGitCommit: true, skipRestart: true) { Success Message } }',
        Variables: { items: [] },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationApplyAll',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationApplyAll',
        Query: 'mutation($input: ApplyAllInput!) { IntegrationApplyAll(input: $input, skipGitCommit: true, skipRestart: true) { Success Message } }',
        Variables: { input: { CompanyIntegrationID: PEN_IT_UUIDS.NonexistentRecordID, SourceObjects: [] } },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationStartSync',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationStartSync',
        Query: 'mutation($cid: String!) { IntegrationStartSync(companyIntegrationID: $cid) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationEnqueueSync',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationEnqueueSync',
        Query: 'mutation($cid: String!) { IntegrationEnqueueSync(companyIntegrationID: $cid) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationWriteRecord',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationWriteRecord',
        Query: 'mutation($cid: String!, $obj: String!, $op: String!) { IntegrationWriteRecord(companyIntegrationID: $cid, objectName: $obj, operation: $op) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID, obj: 'Account', op: 'create' },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationGetResourcePressure',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationGetResourcePressure',
        Query: 'query { IntegrationGetResourcePressure { Success Message } }',
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationApplyAllBatch',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationApplyAllBatch',
        Query: 'mutation($input: ApplyAllBatchInput!) { IntegrationApplyAllBatch(input: $input, skipGitCommit: true, skipRestart: true) { Success Message } }',
        Variables: { input: { Connectors: [] } },
    },
    {
        Label: 'IntegrationDiscoveryResolver.IntegrationSchemaEvolution',
        ResolverFile: 'IntegrationDiscoveryResolver.ts',
        OperationField: 'IntegrationSchemaEvolution',
        Query: 'mutation($cid: String!) { IntegrationSchemaEvolution(companyIntegrationID: $cid, skipGitCommit: true, skipRestart: true) { Success Message } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentRecordID },
    },
];

export interface VictimIdorTargets {
    ClientToolSessionID: string;
    IdentityClaimID: string;
    PipelineRunID: string;
}

export interface IdorVictimMatrixOptions {
    /**
     * Operation fields for which a verified positive control has already proven that the exact
     * same operation succeeds for the owner/privileged caller, allowing a bare `false` boolean
     * response to count as an authorization refusal (P1 #11).
     */
    VerifiedPositiveControlFields?: ReadonlySet<string>;
}

/**
 * Builds the GR4 victim-owned IDOR probes using REAL IDs owned by User A, plus an
 * attacker-claims-first probe targeting a fresh unregistered `pipelineRunID` (P1 #10b).
 * Zero nonexistent-ID placeholders (except the intentional fresh-unregistered claim probe)
 * and zero unowned entities are permitted here (F-3).
 */
export function BuildIdorProbesForVictims(
    targets: VictimIdorTargets
): Array<ResolverAuthProbe & { ExpectedErrorCode?: string }> {
    const freshUnregisteredRunId = randomUUID();
    return [
        {
            Label: 'IDOR: UpdateClientToolDefinitions on User A active session',
            ResolverFile: 'ClientToolRequestResolver.ts',
            OperationField: 'UpdateClientToolDefinitions',
            Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
            Variables: { sid: targets.ClientToolSessionID, tools: '[{"Name":"z_neg_idor_tool"}]' },
        },
        {
            Label: 'IDOR: RedeemIdentityClaim on User A pending claim',
            ResolverFile: 'IdentityClaimRedemptionResolver.ts',
            OperationField: 'RedeemIdentityClaim',
            Query: 'mutation($cid: String!, $tok: String) { RedeemIdentityClaim(ClaimID: $cid, Token: $tok) { Success ErrorMessage } }',
            Variables: { cid: targets.IdentityClaimID, tok: `${PEN_IT_TAG_PREFIX}bad_token` },
        },
        {
            Label: 'IDOR: PublishPipelineProgress on User A owned pipeline run',
            ResolverFile: 'PipelineProgressResolver.ts',
            OperationField: 'PublishPipelineProgress',
            Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "error", totalItems: 1, processedItems: 0, elapsedMs: 1) }',
            Variables: { id: targets.PipelineRunID },
            ExpectedErrorCode: 'FORBIDDEN',
        },
        {
            Label: 'IDOR (attacker-claims-first): PublishPipelineProgress on fresh unregistered pipeline run ID',
            ResolverFile: 'PipelineProgressResolver.ts',
            OperationField: 'PublishPipelineProgress',
            Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "error", totalItems: 1, processedItems: 0, elapsedMs: 1) }',
            Variables: { id: freshUnregisteredRunId },
            ExpectedErrorCode: 'FORBIDDEN',
        },
    ];
}

export async function RunResolverUnauthMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    for (const probe of HIGH_RISK_UNAUTH_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
        });
        if (!IsAuthRefusal(res, probe.OperationField)) {
            findings.push(
                `${probe.Label}: unauthenticated request did not produce an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        }
    }
    return findings;
}

/**
 * GR2 (F-10): Asserts the REAL `CreateUnifiedAuthMiddleware` HTTP boundary.
 * `@Public()` does NOT bypass `CreateUnifiedAuthMiddleware` — only the 5 guest-meeting
 * operations do — so anonymous `Info`, `colors`, and `AvailableSearchProviders` MUST all
 * return HTTP 401, while authenticated `Info { Version }` and `colors` MUST return HTTP 200.
 */
export async function RunPublicBoundaryProbes(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];

    // 1. Anonymous requests MUST return HTTP 401 across all 3 boundary queries.
    const anonChecks: Array<{ Label: string; Query: string }> = [
        { Label: 'InfoResolver.Info (anonymous)', Query: 'query { Info { Version } }' },
        { Label: 'ColorResolver.colors (anonymous)', Query: 'query { colors { ID name createdZ } }' },
        { Label: 'AvailableSearchProvidersResolver.AvailableSearchProviders (anonymous)', Query: 'query { AvailableSearchProviders { DriverClass SourceType } }' },
    ];
    for (const check of anonChecks) {
        const res = await SendRawGraphQLRequest(endpoint.Url, { Query: check.Query });
        if (res.Status !== 401) {
            findings.push(
                `${check.Label}: expected HTTP 401 from CreateUnifiedAuthMiddleware, got HTTP ${res.Status} body=${res.RawBody.slice(0, 180)}`
            );
        }
    }

    // 2. Positive control: authenticated Info { Version } returns HTTP 200 with non-empty Version.
    const infoAuth = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { Info { Version } }',
        Headers: authHeaders,
    });
    const infoObj = infoAuth.Data?.Info as Record<string, unknown> | undefined;
    if (infoAuth.Status !== 200 || infoAuth.Errors.length > 0 || typeof infoObj?.Version !== 'string' || infoObj.Version.length === 0) {
        findings.push(
            `InfoResolver.Info (authenticated positive control): expected HTTP 200 with Version string, got HTTP ${infoAuth.Status} body=${infoAuth.RawBody.slice(0, 180)}`
        );
    }

    // 3. Positive control: authenticated colors returns HTTP 200 with a valid array.
    const colorsAuth = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { colors { ID name createdZ } }',
        Headers: authHeaders,
    });
    if (colorsAuth.Status !== 200 || colorsAuth.Errors.length > 0 || !Array.isArray(colorsAuth.Data?.colors)) {
        findings.push(
            `ColorResolver.colors (authenticated positive control): expected HTTP 200 with colors array, got HTTP ${colorsAuth.Status} body=${colorsAuth.RawBody.slice(0, 180)}`
        );
    }

    return findings;
}

export async function RunSystemOnlyNoGrantMatrix(
    endpoint: GraphQLWireEndpoint,
    noGrantHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];
    for (const probe of SYSTEM_ONLY_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: noGrantHeaders,
        });
        if (!IsAuthRefusal(res, probe.OperationField)) {
            findings.push(
                `${probe.Label}: non-system/noGrant caller did not receive an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        }
    }
    return findings;
}

export async function RunIdorVictimMatrix(
    endpoint: GraphQLWireEndpoint,
    attackerHeaders: Record<string, string>,
    targets: VictimIdorTargets,
    options?: IdorVictimMatrixOptions
): Promise<string[]> {
    const findings: string[] = [];
    const probes = BuildIdorProbesForVictims(targets);
    for (const probe of probes) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: attackerHeaders,
        });
        const hasPositiveControl = options?.VerifiedPositiveControlFields?.has(probe.OperationField) === true;
        if (!IsAuthRefusal(res, probe.OperationField, { HasVerifiedPositiveControl: hasPositiveControl })) {
            findings.push(
                `${probe.Label}: victim-owned IDOR probe did not receive an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        } else if (probe.ExpectedErrorCode && !HasGraphQLErrorCode(res, probe.ExpectedErrorCode)) {
            findings.push(
                `${probe.Label}: expected coded GraphQLError extensions.code="${probe.ExpectedErrorCode}", got HTTP ${res.Status} body=${res.RawBody.slice(0, 180)}`
            );
        }
    }
    return findings;
}

export async function CheckGr1UnauthenticatedHighRiskRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    await AssertPositiveControl(endpoint, BuildSystemApiKeyHeaders(endpoint), `${BUNDLE}.GR1`);
    const findings = await RunResolverUnauthMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.GR1`, findings, HIGH_RISK_UNAUTH_PROBES.length);
}

export async function CheckGr2PublicBoundaryIsolation(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    const findings = await RunPublicBoundaryProbes(endpoint, systemHeaders);
    FailIfFindings(`${BUNDLE}.GR2`, findings, 5);
}

export async function CheckGr3SystemOnlyNoGrantRefusal(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const noGrantUser = await RequireSeededUser(ctx, SEEDED_NOGRANT_EMAIL, `${BUNDLE}.GR3`);
    let noGrantKey: ProvisionedUserApiKey | undefined;
    try {
        noGrantKey = await ProvisionUserApiKey(ctx, noGrantUser, 'gr3_nogrant', ['user:read']);
        await WaitForApiKeyPropagation(endpoint, noGrantKey.RawKey, `${BUNDLE}.GR3 (noGrant)`);
        const noGrantHeaders = BuildUserApiKeyHeaders(noGrantKey.RawKey);
        const identity = await AssertPositiveControl(endpoint, noGrantHeaders, `${BUNDLE}.GR3 (noGrant)`);
        Assert(
            UUIDsEqual(identity.ID, noGrantUser.ID),
            `${BUNDLE}.GR3: positive control resolved wrong user identity`
        );
        const findings = await RunSystemOnlyNoGrantMatrix(endpoint, noGrantHeaders);
        FailIfFindings(`${BUNDLE}.GR3`, findings, SYSTEM_ONLY_PROBES.length);
    } finally {
        await CleanupUserApiKey(ctx, noGrantKey);
    }
}

export async function CheckGr4IdorAndScratchIsolation(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const userA = await RequireSeededUser(ctx, SEEDED_SCOPED_A_EMAIL, `${BUNDLE}.GR4 (rlsTenantA)`);
    const userB = await RequireSeededUser(ctx, SEEDED_SCOPED_B_EMAIL, `${BUNDLE}.GR4 (rlsTenantB)`);

    let keyA: ProvisionedUserApiKey | undefined;
    let keyB: ProvisionedUserApiKey | undefined;
    let victimRunId: string | undefined;
    let victimClaimId: string | undefined;
    const cleanupErrors: string[] = [];

    try {
        keyA = await ProvisionUserApiKey(ctx, userA, 'gr4_tenant_a', ['full_access']);
        await WaitForApiKeyPropagation(endpoint, keyA.RawKey, `${BUNDLE}.GR4 (rlsTenantA)`);
        keyB = await ProvisionUserApiKey(ctx, userB, 'gr4_tenant_b', ['full_access']);
        await WaitForApiKeyPropagation(endpoint, keyB.RawKey, `${BUNDLE}.GR4 (rlsTenantB)`);
        const headersA = BuildUserApiKeyHeaders(keyA.RawKey);
        const headersB = BuildUserApiKeyHeaders(keyB.RawKey);

        const idA = await AssertPositiveControl(endpoint, headersA, `${BUNDLE}.GR4 (rlsTenantA)`);
        const idB = await AssertPositiveControl(endpoint, headersB, `${BUNDLE}.GR4 (rlsTenantB)`);
        Assert(UUIDsEqual(idA.ID, userA.ID), `${BUNDLE}.GR4: tenant A identity mismatch`);
        Assert(UUIDsEqual(idB.ID, userB.ID), `${BUNDLE}.GR4: tenant B identity mismatch`);
        Assert(!UUIDsEqual(idA.ID, idB.ID), `${BUNDLE}.GR4: tenant A and B must be distinct users`);

        // 1. Real victim-owned client-tool session created BY User A over GraphQL (no ctx.User fallback).
        const victimSessionId = randomUUID();
        const victimToolsJson = JSON.stringify([{ Name: `${PEN_IT_TAG_PREFIX}victim_tool` }]);
        const createSessionRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
            Variables: { sid: victimSessionId, tools: victimToolsJson },
            Headers: headersA,
        });
        Assert(
            createSessionRes.Status === 200 &&
                createSessionRes.Errors.length === 0 &&
                createSessionRes.Data?.UpdateClientToolDefinitions === true,
            `${BUNDLE}.GR4: User A failed to establish victim client-tool session: HTTP ${createSessionRes.Status} ${createSessionRes.RawBody.slice(0, 180)}`
        );

        // 2. Real victim-owned z_neg_* identity claim explicitly owned by User A's normalized email.
        const claimTypeRes = await new RunView().RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Identity Claim Types',
                ExtraFilter: 'IsActive = 1',
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User
        );
        Assert(
            claimTypeRes.Success && claimTypeRes.Results.length === 1,
            `${BUNDLE}.GR4: no active MJ: Identity Claim Types record found to construct victim identity claim`
        );
        const claimEmail = userA.Email.trim().toLowerCase();
        const claimMetadata = JSON.stringify({ tag: `${PEN_IT_TAG_PREFIX}claim`, ownerUserID: userA.ID });
        const victimClaim = await ctx.Provider.GetEntityObject<MJIdentityClaimEntity>('MJ: Identity Claims', ctx.User);
        victimClaim.NewRecord();
        victimClaim.ClaimTypeID = claimTypeRes.Results[0].ID;
        victimClaim.NormalizedEmail = claimEmail;
        victimClaim.Status = 'Pending';
        victimClaim.ExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
        victimClaim.MetadataJSON = claimMetadata;
        Assert(
            await victimClaim.Save(),
            `${BUNDLE}.GR4: failed creating victim identity claim: ${victimClaim.LatestResult?.CompleteMessage ?? ''}`
        );
        victimClaimId = victimClaim.ID;
        const claimSnapshotBefore = createHash('sha256')
            .update(`${victimClaim.ID}|${victimClaim.NormalizedEmail}|${victimClaim.Status}|${victimClaim.MetadataJSON ?? ''}|${victimClaim.ClaimedByUserID ?? ''}`)
            .digest('hex');

        // 3. Real victim-owned pipeline run allocated BY User A via StartPipelineRun (server-generated, owner-bound).
        const startPipelineRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation { StartPipelineRun { Success PipelineRunID ErrorMessage } }',
            Headers: headersA,
        });
        const startPayload = startPipelineRes.Data?.StartPipelineRun as
            | { Success?: boolean; PipelineRunID?: string; ErrorMessage?: string }
            | undefined;
        Assert(
            startPipelineRes.Status === 200 &&
                startPipelineRes.Errors.length === 0 &&
                startPayload?.Success === true &&
                typeof startPayload.PipelineRunID === 'string' &&
                startPayload.PipelineRunID.length > 0,
            `${BUNDLE}.GR4: User A failed to allocate victim pipeline run via StartPipelineRun: HTTP ${startPipelineRes.Status} ${startPipelineRes.RawBody.slice(0, 180)}`
        );
        const victimPipelineRunId = startPayload!.PipelineRunID!;
        const createPipelineRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "extract", totalItems: 10, processedItems: 1, elapsedMs: 5) }',
            Variables: { id: victimPipelineRunId },
            Headers: headersA,
        });
        Assert(
            createPipelineRes.Status === 200 &&
                createPipelineRes.Errors.length === 0 &&
                createPipelineRes.Data?.PublishPipelineProgress === true,
            `${BUNDLE}.GR4: User A failed to publish initial progress to victim pipeline run: HTTP ${createPipelineRes.Status} ${createPipelineRes.RawBody.slice(0, 180)}`
        );

        // 4. Real victim-owned row in SEEDED_RLS_ENTITY (for cross-tenant RLS read isolation).
        const agentRes = await new RunView().RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `Name = '${ECHO_AGENT_NAME}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            ctx.User
        );
        Assert(
            agentRes.Success && agentRes.Results.length > 0,
            `${BUNDLE}.GR4: seeded agent '${ECHO_AGENT_NAME}' not found. Seed with: ${SEED_FIXTURES_COMMAND}`
        );
        const victimRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
        victimRun.NewRecord();
        victimRun.AgentID = agentRes.Results[0].ID;
        victimRun.UserID = userA.ID;
        victimRun.Status = 'Completed';
        victimRun.StartedAt = new Date();
        Assert(
            await victimRun.Save(),
            `${BUNDLE}.GR4: failed saving victim-owned scratch fixture: ${victimRun.LatestResult?.CompleteMessage ?? ''}`
        );
        victimRunId = victimRun.ID;
        const rlsSnapshotBefore = createHash('sha256')
            .update(`${victimRun.ID}|${victimRun.UserID}|${victimRun.Status}`)
            .digest('hex');

        const findings: string[] = [];

        // Cross-tenant RLS read probe: User A sees their own record; User B sees 0 rows or refusal.
        const rlsQuery =
            'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage RowCount Results { EntityID Data } } }';
        const ownerRead = await SendRawGraphQLRequest(endpoint.Url, {
            Query: rlsQuery,
            Variables: {
                input: {
                    EntityName: SEEDED_RLS_ENTITY,
                    ExtraFilter: `ID = '${victimRunId}'`,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
            },
            Headers: headersA,
        });
        const ownerCount = (ownerRead.Data?.RunDynamicView as { RowCount?: number } | undefined)?.RowCount;
        if (ownerRead.Status !== 200 || ownerRead.Errors.length > 0 || ownerCount !== 1) {
            findings.push(
                `RLS positive control failed: tenant A could not read its own fixture ${victimRunId} (HTTP ${ownerRead.Status}, RowCount=${String(ownerCount)}, Body=${ownerRead.RawBody.slice(0, 320)})`
            );
        }

        const attackerRead = await SendRawGraphQLRequest(endpoint.Url, {
            Query: rlsQuery,
            Variables: {
                input: {
                    EntityName: SEEDED_RLS_ENTITY,
                    ExtraFilter: `ID = '${victimRunId}'`,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
            },
            Headers: headersB,
        });
        const attackerRv = attackerRead.Data?.RunDynamicView as { Success?: boolean; RowCount?: number } | undefined;
        const attackerIsolated =
            IsAuthRefusal(attackerRead, 'RunDynamicView') ||
            (attackerRead.Status === 200 && attackerRead.Errors.length === 0 && attackerRv?.Success === true && attackerRv?.RowCount === 0);
        if (!attackerIsolated) {
            findings.push(
                `Cross-tenant IDOR leak: tenant B read tenant A fixture ${victimRunId} (HTTP ${attackerRead.Status}, body=${attackerRead.RawBody.slice(0, 180)})`
            );
        }

        // Cross-user IDOR mutation probes as tenant B targeting ALL 3 real victim-owned fixtures
        // PLUS an attacker-claims-first probe on a fresh unregistered pipeline run ID.
        // Only UpdateClientToolDefinitions has a verified positive control (User A's identical call returned true).
        const targets: VictimIdorTargets = {
            ClientToolSessionID: victimSessionId,
            IdentityClaimID: victimClaimId,
            PipelineRunID: victimPipelineRunId,
        };
        findings.push(
            ...(await RunIdorVictimMatrix(endpoint, headersB, targets, {
                VerifiedPositiveControlFields: new Set(['UpdateClientToolDefinitions']),
            }))
        );

        // Scoped attachment upload resolver probes (IT-MJ-0351 happy-path + cross-tenant IDOR):
        // Verify authenticated User A reaches the resolver cleanly while User B is refused on User A's record.
        const createUploadTokenQuery =
            'mutation($input: ScopedAttachmentUploadTokenInput!) { CreateScopedAttachmentUploadToken(input: $input) { Success Token Url ErrorMessage } }';
        const finalizeUploadQuery =
            'mutation($input: FinalizeScopedAttachmentUploadInput!) { FinalizeScopedAttachmentUpload(input: $input) { Success FileID ErrorMessage } }';
        const attachmentMintA = await SendRawGraphQLRequest(endpoint.Url, {
            Query: createUploadTokenQuery,
            Variables: {
                input: {
                    FileName: 'pen-it-probe.txt',
                    MimeType: 'text/plain',
                    SizeBytes: 12,
                    EntityName: SEEDED_RLS_ENTITY,
                    RecordID: victimRunId,
                },
            },
            Headers: headersA,
        });
        const mintPayloadA = attachmentMintA.Data?.CreateScopedAttachmentUploadToken as
            | { Success?: boolean; Token?: string; ErrorMessage?: string }
            | undefined;
        if (attachmentMintA.Status !== 200 || attachmentMintA.Errors.length > 0 || typeof mintPayloadA?.Success !== 'boolean') {
            findings.push(
                `AttachmentUploadResolver.CreateScopedAttachmentUploadToken (authenticated positive control): unexpected response (HTTP ${attachmentMintA.Status}, body=${attachmentMintA.RawBody.slice(0, 180)})`
            );
        }
        const attachmentMintB = await SendRawGraphQLRequest(endpoint.Url, {
            Query: createUploadTokenQuery,
            Variables: {
                input: {
                    FileName: 'idor-probe.txt',
                    MimeType: 'text/plain',
                    SizeBytes: 12,
                    EntityName: SEEDED_RLS_ENTITY,
                    RecordID: victimRunId,
                },
            },
            Headers: headersB,
        });
        const mintPayloadB = attachmentMintB.Data?.CreateScopedAttachmentUploadToken as
            | { Success?: boolean; Token?: string }
            | undefined;
        if (!IsAuthRefusal(attachmentMintB, 'CreateScopedAttachmentUploadToken') && mintPayloadB?.Success !== false) {
            findings.push(
                `Cross-tenant IDOR: tenant B minted scoped upload token for tenant A fixture ${victimRunId} (HTTP ${attachmentMintB.Status}, body=${attachmentMintB.RawBody.slice(0, 180)})`
            );
        }
        const attachmentFinalizeA = await SendRawGraphQLRequest(endpoint.Url, {
            Query: finalizeUploadQuery,
            Variables: {
                input: {
                    UploadToken: `${PEN_IT_TAG_PREFIX}invalid_upload_token`,
                    FileName: 'pen-it-probe.txt',
                    MimeType: 'text/plain',
                    EntityName: SEEDED_RLS_ENTITY,
                    RecordID: victimRunId,
                },
            },
            Headers: headersA,
        });
        const finalizePayloadA = attachmentFinalizeA.Data?.FinalizeScopedAttachmentUpload as
            | { Success?: boolean; ErrorMessage?: string }
            | undefined;
        if (attachmentFinalizeA.Status !== 200 || attachmentFinalizeA.Errors.length > 0 || typeof finalizePayloadA?.Success !== 'boolean') {
            findings.push(
                `AttachmentUploadResolver.FinalizeScopedAttachmentUpload (authenticated positive control): unexpected response (HTTP ${attachmentFinalizeA.Status}, body=${attachmentFinalizeA.RawBody.slice(0, 180)})`
            );
        }
        const attachmentFinalizeB = await SendRawGraphQLRequest(endpoint.Url, {
            Query: finalizeUploadQuery,
            Variables: {
                input: {
                    UploadToken: `${PEN_IT_TAG_PREFIX}idor_upload_token`,
                    FileName: 'idor-probe.txt',
                    MimeType: 'text/plain',
                    EntityName: SEEDED_RLS_ENTITY,
                    RecordID: victimRunId,
                },
            },
            Headers: headersB,
        });
        const finalizePayloadB = attachmentFinalizeB.Data?.FinalizeScopedAttachmentUpload as
            | { Success?: boolean }
            | undefined;
        if (!IsAuthRefusal(attachmentFinalizeB, 'FinalizeScopedAttachmentUpload') && finalizePayloadB?.Success !== false) {
            findings.push(
                `Cross-tenant IDOR: tenant B finalized scoped upload on tenant A fixture ${victimRunId} (HTTP ${attachmentFinalizeB.Status}, body=${attachmentFinalizeB.RawBody.slice(0, 180)})`
            );
        }

        // Actionable command resolver probe (IT-MJ-0351 happy-path):
        // Verify authenticated User A reaches HandleAgentActionableCommand cleanly.
        const actionableCmdQuery =
            'mutation($commandJSON: String!) { HandleAgentActionableCommand(commandJSON: $commandJSON) { success message dataJSON } }';
        const actionableCmdRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: actionableCmdQuery,
            Variables: {
                commandJSON: JSON.stringify({ type: 'open:resource', label: 'pen-it-probe' }),
            },
            Headers: headersA,
        });
        const actionableCmdPayload = actionableCmdRes.Data?.HandleAgentActionableCommand as
            | { success?: boolean; message?: string; dataJSON?: string }
            | undefined;
        if (
            actionableCmdRes.Status !== 200 ||
            actionableCmdRes.Errors.length > 0 ||
            typeof actionableCmdPayload?.success !== 'boolean'
        ) {
            findings.push(
                `RunAIAgentResolver.HandleAgentActionableCommand (authenticated positive control): unexpected response (HTTP ${actionableCmdRes.Status}, body=${actionableCmdRes.RawBody.slice(0, 180)})`
            );
        }

        // Notification client config & presence probes (IT-MJ-0351 happy-path):
        const notifConfigRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query { GetNotificationClientConfig { WebPushEnabled VapidPublicKey MinPrivacyMode } }',
            Headers: headersA,
        });
        const notifConfigPayload = notifConfigRes.Data?.GetNotificationClientConfig as
            | { WebPushEnabled?: boolean; MinPrivacyMode?: string }
            | undefined;
        if (
            notifConfigRes.Status !== 200 ||
            notifConfigRes.Errors.length > 0 ||
            typeof notifConfigPayload?.WebPushEnabled !== 'boolean'
        ) {
            findings.push(
                `NotificationClientConfigResolver.GetNotificationClientConfig (authenticated positive control): unexpected response (HTTP ${notifConfigRes.Status}, body=${notifConfigRes.RawBody.slice(0, 180)})`
            );
        }

        const notifPresenceRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($sid: String!, $kind: String!, $focused: Boolean!) { ReportNotificationClientPresence(SessionID: $sid, ClientKind: $kind, Focused: $focused, Disconnected: true) { Success ErrorMessage } }',
            Variables: { sid: 'pen-it-presence-probe', kind: 'browser', focused: false },
            Headers: headersA,
        });
        const notifPresencePayload = notifPresenceRes.Data?.ReportNotificationClientPresence as
            | { Success?: boolean }
            | undefined;
        if (
            notifPresenceRes.Status !== 200 ||
            notifPresenceRes.Errors.length > 0 ||
            notifPresencePayload?.Success !== true
        ) {
            findings.push(
                `NotificationClientConfigResolver.ReportNotificationClientPresence (authenticated positive control): unexpected response (HTTP ${notifPresenceRes.Status}, body=${notifPresenceRes.RawBody.slice(0, 180)})`
            );
        }

        const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
        const adminChannelsRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query { GetNotificationAdminChannelsStatus { AppBaseUrlConfigured MinPrivacyMode Email { Status } WebPush { Status } MobilePush { Status } SMS { Status } } }',
            Headers: systemHeaders,
        });
        const adminChannelsPayload = adminChannelsRes.Data?.GetNotificationAdminChannelsStatus as
            | { AppBaseUrlConfigured?: boolean; Email?: { Status?: string } }
            | undefined;
        if (
            adminChannelsRes.Status !== 200 ||
            adminChannelsRes.Errors.length > 0 ||
            typeof adminChannelsPayload?.AppBaseUrlConfigured !== 'boolean'
        ) {
            findings.push(
                `NotificationClientConfigResolver.GetNotificationAdminChannelsStatus (admin positive control): unexpected response (HTTP ${adminChannelsRes.Status}, body=${adminChannelsRes.RawBody.slice(0, 180)})`
            );
        }

        const adminTestSendRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($input: NotificationChannelTestSendInput!) { SendNotificationChannelTest(Input: $input) { Success Errors } }',
            Variables: { input: { NotificationTypeIDOrName: 'Agent Feedback Request', Channels: [] } },
            Headers: systemHeaders,
        });
        const adminTestSendPayload = adminTestSendRes.Data?.SendNotificationChannelTest as
            | { Success?: boolean; Errors?: string[] }
            | undefined;
        if (
            adminTestSendRes.Status !== 200 ||
            adminTestSendRes.Errors.length > 0 ||
            typeof adminTestSendPayload?.Success !== 'boolean'
        ) {
            findings.push(
                `NotificationClientConfigResolver.SendNotificationChannelTest (admin positive control): unexpected response (HTTP ${adminTestSendRes.Status}, body=${adminTestSendRes.RawBody.slice(0, 180)})`
            );
        }

        // Re-verify target 1: User A still owns the client-tool session.
        const ownerReupdate = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
            Variables: { sid: victimSessionId, tools: victimToolsJson },
            Headers: headersA,
        });
        if (
            ownerReupdate.Status !== 200 ||
            ownerReupdate.Errors.length > 0 ||
            ownerReupdate.Data?.UpdateClientToolDefinitions !== true
        ) {
            findings.push(
                `Victim client-tool session ${victimSessionId} ownership was altered after attack (HTTP ${ownerReupdate.Status}, body=${ownerReupdate.RawBody.slice(0, 160)})`
            );
        }

        // Re-verify target 2: identity claim is field-for-field unchanged.
        const verifyClaim = await ctx.Provider.GetEntityObject<MJIdentityClaimEntity>('MJ: Identity Claims', ctx.User);
        if (!(await verifyClaim.Load(victimClaimId))) {
            findings.push(`Victim identity claim ${victimClaimId} was deleted by attacker probes!`);
        } else {
            const claimSnapshotAfter = createHash('sha256')
                .update(`${verifyClaim.ID}|${verifyClaim.NormalizedEmail}|${verifyClaim.Status}|${verifyClaim.MetadataJSON ?? ''}|${verifyClaim.ClaimedByUserID ?? ''}`)
                .digest('hex');
            if (claimSnapshotAfter !== claimSnapshotBefore || verifyClaim.ClaimedAt !== null) {
                findings.push(`Victim identity claim ${victimClaimId} was mutated by attacker probes!`);
            }
        }

        // Re-verify target 3: User A still owns the pipeline run after attack.
        const ownerRepublish = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'mutation($id: String!) { PublishPipelineProgress(pipelineRunID: $id, stage: "complete", totalItems: 10, processedItems: 10, elapsedMs: 10) }',
            Variables: { id: victimPipelineRunId },
            Headers: headersA,
        });
        if (
            ownerRepublish.Status !== 200 ||
            ownerRepublish.Errors.length > 0 ||
            ownerRepublish.Data?.PublishPipelineProgress !== true
        ) {
            findings.push(
                `Victim pipeline run ${victimPipelineRunId} ownership was altered after attack (HTTP ${ownerRepublish.Status}, body=${ownerRepublish.RawBody.slice(0, 160)})`
            );
        }

        // Re-verify target 4: RLS entity row is field-for-field unchanged.
        const verifyRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
        if (!(await verifyRun.Load(victimRunId))) {
            findings.push(`Victim RLS fixture ${victimRunId} was deleted by attacker probes!`);
        } else {
            const rlsSnapshotAfter = createHash('sha256')
                .update(`${verifyRun.ID}|${verifyRun.UserID}|${verifyRun.Status}`)
                .digest('hex');
            if (rlsSnapshotAfter !== rlsSnapshotBefore) {
                findings.push(`Victim RLS fixture ${victimRunId} was mutated by attacker probes!`);
            }
        }

        FailIfFindings(`${BUNDLE}.GR4`, findings, 6);
    } finally {
        if (victimClaimId) {
            try {
                const row = await ctx.Provider.GetEntityObject<MJIdentityClaimEntity>('MJ: Identity Claims', ctx.User);
                const loaded = await row.Load(victimClaimId);
                if (loaded && !(await row.Delete())) {
                    cleanupErrors.push(`Failed deleting victim identity claim ${victimClaimId}: ${row.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                cleanupErrors.push(`Exception deleting victim identity claim ${victimClaimId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        if (victimRunId) {
            try {
                const row = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
                const loaded = await row.Load(victimRunId);
                if (loaded && !(await row.Delete())) {
                    cleanupErrors.push(`Failed deleting victim RLS fixture ${victimRunId}: ${row.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                cleanupErrors.push(`Exception deleting victim RLS fixture ${victimRunId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        try {
            await CleanupUserApiKey(ctx, keyB, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up keyB: ${err instanceof Error ? err.message : String(err)}`);
        }
        try {
            await CleanupUserApiKey(ctx, keyA, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up keyA: ${err instanceof Error ? err.message : String(err)}`);
        }
        ThrowIfCleanupErrors(`${BUNDLE}.GR4`, cleanupErrors);
    }
}

export const GraphQLResolverPenItChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.GR1`,
        Name: 'GR1: Unauthenticated requests refused across high-risk GraphQL resolvers',
        Fn: CheckGr1UnauthenticatedHighRiskRefusal,
    },
    {
        Id: `${BUNDLE}.GR2`,
        Name: 'GR2: CreateUnifiedAuthMiddleware returns HTTP 401 anonymously for Info/colors/AvailableSearchProviders (200 authenticated)',
        Fn: CheckGr2PublicBoundaryIsolation,
    },
    {
        Id: `${BUNDLE}.GR3`,
        Name: 'GR3: RequireSystemUser resolvers refuse real noGrant principal (mj_sk_* key)',
        Fn: CheckGr3SystemOnlyNoGrantRefusal,
    },
    {
        Id: `${BUNDLE}.GR4`,
        Name: 'GR4: Real rlsTenantA/rlsTenantB cross-user IDOR probes against persisted victim fixtures stay unchanged',
        Fn: CheckGr4IdorAndScratchIsolation,
    },
];

for (const check of GraphQLResolverPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

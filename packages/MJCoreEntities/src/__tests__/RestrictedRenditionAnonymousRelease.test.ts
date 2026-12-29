import { afterEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { EmployeeEntity, HRUser, Intern, SECRET_SALARY } from '../../../MJServer/src/__tests__/fieldSecurityFixtures';
import { type ArtifactEmbedSnapshotEnvelope, BuildPageEmbedRecipeKey, IsPageEmbedRecipeKey, ParsePageEmbedRecipeKey } from '../custom/ArtifactPublicationPolicy';
import { EvaluateRestrictedRenditionForAnonymousRelease } from '../custom/RestrictedRenditionPolicyEvaluator';
import { MergeAudienceSnapshots, RegisterPageEmbedEvidenceVerifier, ResolveArtifactCurrentAudience } from '../custom/RestrictedRenditionAudienceLoader';
import {
    CheckRestrictedRenditionAgainstExistingArtifactReaders, CheckRestrictedRenditionsForAnonymousRelease
} from '../custom/RestrictedRenditionEntitlementGuard';

const artifact = 'aaaaaaaa-1111-4444-8888-000000000001';
const version = 'bbbbbbbb-1111-4444-8888-000000000002';
const pageVersion = 'cccccccc-1111-4444-8888-000000000003';
const policy = {
    RestrictedFields: [{ EntityName: 'Employees', Fields: ['Salary'] }],
    PublisherPolicy: { AllowWidening: true }
};
const permitted = JSON.stringify(policy);
const snapshot = { RecipeKey: 'page-embed:' + pageVersion + ':block', SourceArtifactVersionID: version, Status: 'Published' };
const system = HRUser();
const page = 'dddddddd-1111-4444-8888-000000000004';

function compositeEnvelope(): ArtifactEmbedSnapshotEnvelope {
    const source = { ArtifactID: page, ArtifactVersionID: version, VersionNumber: 1, ContentHash: null, ContentDigest: 'digest' };
    return {
        Signature: 'verified-by-host',
        Payload: {
            Approval: {
                SchemaVersion: 1, EnvironmentID: page, PageID: page, PageVersionID: pageVersion, BlockID: 'block',
                VariantKey: null, SpecDigest: 'spec', BlockDigest: 'block', PublisherUserID: HRUser().ID,
                Audience: 'Both', Artifact: source, NestedArtifacts: [], Sources: [], PolicyDigest: 'policy'
            },
            State: 'Approved', CheckedAt: '2026-01-01', CapturedAt: '2026-01-01', Model: {},
            Media: [{ OccurrenceKey: 'movie', ArtifactID: artifact.toUpperCase(), ArtifactVersionID: version,
                FileID: page, Kind: 'Video', ContentType: 'video/mp4', StorageObjectDigest: 'file' }]
        }
    };
}

function makeProvider(rows: object[] = [snapshot], failed = '', current = pageVersion.toUpperCase()) {
    const employees = EmployeeEntity();
    const data: Record<string, object[]> = {
        'MJ: Artifact Versions': [{ ID: version, ArtifactID: artifact }],
        'MJ: Artifacts': [{ ID: artifact }],
        'MJ: Artifact Renditions': rows,
        'MJ: Pages': [{ ID: page, CurrentPublishedVersionID: current, Status: 'Published' }]
    };
    const query = vi.fn((params: RunViewParams) => ({
        Success: params.EntityName !== failed, Results: data[params.EntityName] ?? []
    }));
    const provider: Partial<IMetadataProvider> = { EntityByName: name => name === 'Employees' ? employees : undefined };
    return { Provider: Object.assign(provider, {
        RunView: query, RunViews: (params: RunViewParams[]) => params.map(p => query(p))
    }) as IMetadataProvider, Query: query };
}

afterEach(() => vi.restoreAllMocks());

describe('anonymous release', () => {
    const evaluate = (raw: string | null, actor = HRUser()) =>
        EvaluateRestrictedRenditionForAnonymousRelease(raw, actor, makeProvider().Provider, 'Page');
    it('requires field entitlement even when widening is explicitly authorized', () => {
        const denied = evaluate(permitted, Intern());
        expect(denied.Allowed).toBe(false);
        expect(JSON.stringify(denied)).not.toContain(String(SECRET_SALARY));
        expect(evaluate(permitted)).toEqual({ Allowed: true });
    });
    it.each([null, '', '{', '{}', '[]', '{"PublisherPolicy":{"AllowWidening":1}}',
        '{"PublisherPolicy":{"AllowWidening":false}}', '{"PublisherPolicy":{"AllowWidening":true,"RequireGranteeEntitlement":true}}',
        JSON.stringify({ ...policy, EntitledRoleNames: ['not-hr'] }),
        JSON.stringify({ PublisherPolicy: { AllowWidening: true, AllowedEmails: [] } })
    ])('denies malformed or insufficient policy %s', raw => {
        expect(evaluate(raw)).toMatchObject({ Allowed: false, Reason: expect.any(String) });
    });
    it('requires an active publisher', () => {
        const actor = HRUser();
        actor.IsActive = false;
        expect(evaluate(permitted, actor).Allowed).toBe(false);
    });
    it('checks every restricted rendition, including a denial after an allowed row', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
        const rows = [permitted, '{}'].map((DataPolicyJSON, i) => ({
            ID: i ? version : artifact, SourceArtifactVersionID: version, ContainsRestrictedData: true, DataPolicyJSON
        }));
        const check = (input: object[], fail = '') =>
            CheckRestrictedRenditionsForAnonymousRelease(makeProvider(input, fail).Provider, [artifact], HRUser(), 'Page');
        expect(await check(rows)).toMatchObject({ Allowed: false });
        expect((await check(rows)).Indeterminate).toBeFalsy();
        expect((await check([{ ...rows[0], ID: null }])).Allowed).toBe(false);
        expect((await check(rows.slice(0, 1))).Allowed).toBe(true);
        expect(await check([], 'MJ: Artifact Renditions')).toMatchObject({ Allowed: false, Indeterminate: true });
    });
    it('denies missing system identities before policy lookup', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const { Provider, Query } = makeProvider();
        expect((await CheckRestrictedRenditionsForAnonymousRelease(Provider, [artifact], system, 'Page')).Allowed).toBe(false);
        expect(Query).not.toHaveBeenCalled();
    });
    it('denies on system identity failure', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockRejectedValue(new Error('unavailable'));
        expect(await CheckRestrictedRenditionsForAnonymousRelease(makeProvider().Provider, [artifact], system, 'Page'))
            .toMatchObject({ Allowed: false, Indeterminate: true });
    });
});

describe('Page rendition recipe keys', () => {
    it('canonicalizes case and reserves malformed names without accepting them', () => {
        const key = BuildPageEmbedRecipeKey(pageVersion.toUpperCase(), 'Block');
        expect(key).toBe(snapshot.RecipeKey);
        expect(ParsePageEmbedRecipeKey(key)).toEqual({ PageVersionID: pageVersion, BlockID: 'block' });
        expect(IsPageEmbedRecipeKey('PAGE-EMBED:bad')).toBe(true);
        expect(ParsePageEmbedRecipeKey('PAGE-EMBED:bad')).toBeNull();
        expect(IsPageEmbedRecipeKey('thumbnail')).toBe(false);
        expect(() => BuildPageEmbedRecipeKey('bad', 'a')).toThrow();
        expect(() => BuildPageEmbedRecipeKey(pageVersion, 'a'.repeat(65))).toThrow();
        expect(() => BuildPageEmbedRecipeKey(pageVersion, 'a:b')).toThrow();
    });
});

describe('live Page audiences', () => {
    it('prevents reclassification even under a widening policy', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
        const { Provider, Query } = makeProvider();
        const decision = await CheckRestrictedRenditionAgainstExistingArtifactReaders(Provider, version, null, permitted, HRUser());
        expect(decision.Allowed).toBe(false);
        const result = await ResolveArtifactCurrentAudience(Provider, artifact, system);
        expect(result && MergeAudienceSnapshots([result])).toMatchObject({
            HasBroadOrDynamicAudience: true, HasLivePageEmbed: true, BroadAudienceReasons: ['published MJ Page embed']
        });
        expect(Query.mock.calls.some(([p]) => p.EntityName === 'MJ: Pages' && p.BypassCache)).toBe(true);
    });
    it('ignores superseded versions and withdrawn snapshots', async () => {
        for (const { Provider } of [makeProvider([snapshot], '', version), makeProvider([{ ...snapshot, Status: 'Cancelled' }])]) {
            expect((await ResolveArtifactCurrentAudience(Provider, artifact, system))?.HasBroadOrDynamicAudience).toBe(false);
        }
    });
    it('counts media and nested references only for verified, current public approvals', async () => {
        const { Provider } = makeProvider([{ ...snapshot, Status: 'Ready', EvidenceJSON: 'signed' }]);
        const envelope = compositeEnvelope();
        const resolve = () => ResolveArtifactCurrentAudience(Provider, artifact, system);
        RegisterPageEmbedEvidenceVerifier(Provider, () => envelope);
        expect((await resolve())?.HasLivePageEmbed).toBe(true);
        envelope.Payload.Media = [];
        expect((await resolve())?.HasLivePageEmbed).toBe(false);
        const approval = envelope.Payload.Approval;
        approval.NestedArtifacts.push({ ...approval.Artifact, ArtifactID: artifact });
        expect((await resolve())?.HasLivePageEmbed).toBe(true);
        approval.Audience = 'Authenticated';
        expect((await resolve())?.HasLivePageEmbed).toBe(false);
        approval.PageID = version;
        expect(await resolve()).toBeNull();
        RegisterPageEmbedEvidenceVerifier(Provider, () => null);
        expect(await resolve()).toBeNull();
    });
    it('fails closed on unavailable audience data', async () => {
        expect(await ResolveArtifactCurrentAudience(makeProvider([snapshot], 'MJ: Pages').Provider, artifact, system)).toBeNull();
    });
});

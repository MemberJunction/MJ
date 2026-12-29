import { RunInEntityTransaction, type UserInfo } from '@memberjunction/core';
import type { ApprovedArtifactVersion, MJArtifactRenditionEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { ComputeSnapshotIntervalMs } from '@memberjunction/artifacts-core';
import { UUIDsEqual } from '@memberjunction/global';
import { ParseAndSanitizePageSpec, type IPageSpec } from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pages/pagesData.js';
import { RunWithPageLock } from '../pages/actions/BasePagesAction.js';
import { ArtifactProjectionRegistry } from './ArtifactProjectionRegistry.js';
import { ArtifactSnapshotSigner, AUTHORIZATION_WINDOW_MS, IsFreshSnapshot, SnapshotDigest, type SnapshotPayload } from './ArtifactSnapshotSigner.js';
import { SnapshotDenial } from './SnapshotDenial.js';
import { ArtifactSnapshotStore } from './ArtifactSnapshotStore.js';
import { AssertPublishingIdentity, AuthorizeArtifacts, RequirePageAccess, ResolveSnapshotPublisher } from './SnapshotPublisherResolver.js';
import { MatchesPageEmbed, PageEmbeds, type PageEmbed } from './PageEmbeds.js';

type Projection = Awaited<ReturnType<ArtifactProjectionRegistry['Project']>>;
interface CaptureOptions {
    ExpectedSpecDigest?: string;
    Now?: Date;
}
interface SweepTotals {
    Authorized: number;
    Refreshed: number;
    Withdrawn: number;
    ReapprovalRequired: number;
    Failed: number;
}

function authorization(now: Date) {
    return { CheckedAt: now.toISOString(), AuthorizedAt: now.toISOString(), ExpiresAt: new Date(now.getTime() + AUTHORIZATION_WINDOW_MS).toISOString() };
}

function nextRefresh(embed: PageEmbed, now: Date, prior?: string): string | undefined {
    const interval = ComputeSnapshotIntervalMs(embed.Props.SnapshotPolicy ?? { Mode: 'Frozen' });
    if (!interval) return undefined;
    const base = prior ? Date.parse(prior) : now.getTime();
    return new Date(base + (1 + Math.floor((now.getTime() - base) / interval)) * interval).toISOString();
}

export class ArtifactSnapshotService {
    constructor(private readonly signer = new ArtifactSnapshotSigner()) {}

    public async CapturePageVersionSnapshots(provider: PagesDataProvider, version: MJPageVersionEntity, spec: IPageSpec,
        publisher: UserInfo, options: CaptureOptions = {}): Promise<string[]> {
        const embeds = PageEmbeds(spec);
        const specDigest = SnapshotDigest(spec);
        if (version.Status !== 'Draft' || (options.ExpectedSpecDigest && options.ExpectedSpecDigest !== specDigest)) throw new Error('Draft changed.');
        if (!embeds.length) return [];
        this.signer.RequireConfigured();
        this.signer.Register(provider);
        AssertPublishingIdentity(publisher, publisher.ID);
        const user = await ResolveSnapshotPublisher(provider, publisher.ID);
        RequirePageAccess(provider, user);
        const store = await ArtifactSnapshotStore.ForProvider(provider);
        const now = options.Now ?? new Date();
        const captures = await Promise.all(embeds.map(async embed => {
            const row = await store.Load(version.ID, embed.BlockID);
            const prior = row && this.signer.Read(row)?.Payload;
            // A client capture immediately followed by PublishPageAction reviews the same draft twice.
            // Recheck authority and provenance, but do not execute the data source a second time.
            if (prior && prior.State === 'Approved' && !prior.ReapprovalRequired && IsFreshSnapshot(prior, now) &&
                UUIDsEqual(user.ID, prior.Approval.PublisherUserID) && MatchesPageEmbed(prior, embed, version.PageID, version.ID, spec)) {
                const current = await this.project(provider, user, version.ID, embed, false);
                if (prior.SourceFingerprint === current.SourceFingerprint && prior.Approval.PolicyDigest === current.PolicyDigest) {
                    return { BlockID: embed.BlockID, PriorDigest: row.InputDigest };
                }
            }
            const output = await this.project(provider, user, version.ID, embed, true);
            await this.assertStable(provider, user, version.ID, embed, output);
            return { BlockID: embed.BlockID, Signed: this.signer.Sign(this.payload(version, embed, specDigest, user, output, now)) };
        }));
        await RunInEntityTransaction(provider, async () => {
            const data = new PagesDataAccess(provider, user);
            const [page, draft] = await Promise.all([data.LoadPage(version.PageID), data.LoadVersion(version.ID)]);
            if (!page || page.Status === 'Archived' || draft?.Status !== 'Draft' ||
                !UUIDsEqual(draft.PageID, page.ID) || draft.SpecJSON !== version.SpecJSON) throw new Error('Stale draft.');
            for (const capture of captures) {
                if (capture.Signed) await store.Save(capture.Signed);
                else {
                    const current = await store.Load(version.ID, capture.BlockID);
                    if (!current || current.InputDigest !== capture.PriorDigest || !this.signer.Read(current)) throw new Error('Approval changed.');
                }
            }
        });
        return embeds.map(embed => embed.BlockID);
    }

    private project(provider: PagesDataProvider, user: UserInfo, versionID: string, embed: PageEmbed, execute: boolean,
        expectedVersions?: readonly ApprovedArtifactVersion[]) {
        return new ArtifactProjectionRegistry(provider, user, versionID, embed, execute, expectedVersions).Project();
    }

    private async assertStable(provider: PagesDataProvider, user: UserInfo, versionID: string, embed: PageEmbed, captured: Projection): Promise<void> {
        const check = await this.project(provider, user, versionID, embed, false);
        if (check.SourceFingerprint !== captured.SourceFingerprint || check.PolicyDigest !== captured.PolicyDigest) throw new Error('Approval inputs changed.');
        const ids = [check.Artifact, ...check.NestedArtifacts].map(item => item.ArtifactID);
        await AuthorizeArtifacts(provider, ids, user, embed.Props.Audience !== 'Authenticated');
    }

    private payload(version: MJPageVersionEntity, embed: PageEmbed, specDigest: string, user: UserInfo,
        output: Projection, now: Date, prior?: string): SnapshotPayload {
        const { Artifact, NestedArtifacts, Sources, PolicyDigest, Media, Model, SourceFingerprint, SvgAssets } = output;
        const captured = now.toISOString();
        return {
            Approval: { SchemaVersion: 1, EnvironmentID: this.signer.EnvironmentID, PageID: version.PageID,
                PageVersionID: version.ID, BlockID: embed.BlockID, VariantKey: embed.VariantKey, SpecDigest: specDigest,
                BlockDigest: embed.BlockDigest, PublisherUserID: user.ID, Audience: embed.Props.Audience,
                SnapshotPolicy: embed.Props.SnapshotPolicy, Artifact, NestedArtifacts, Sources, PolicyDigest },
            State: 'Approved', CapturedAt: captured, ...authorization(now), NextRefreshAt: nextRefresh(embed, now, prior),
            SourceFingerprint, Media, SvgAssets, Model: Model.Audience === 'Authenticated' ? Model : { ...Model, CapturedAt: captured }
        };
    }

    public async SweepAndRefreshActiveSnapshots(provider: PagesDataProvider, now = new Date(), heartbeat?: () => Promise<void>): Promise<SweepTotals> {
        this.signer.RequireConfigured();
        this.signer.Register(provider);
        const totals: SweepTotals = { Authorized: 0, Refreshed: 0, Withdrawn: 0, ReapprovalRequired: 0, Failed: 0 };
        try {
            const store = await ArtifactSnapshotStore.ForProvider(provider);
            for await (const rows of store.ActiveBatches()) {
                await this.sweepBatch(provider, store, rows, now, totals);
                await heartbeat?.();
            }
        } catch {
            // A storage or scan failure is one failed sweep, with no decision about unread rows.
            totals.Failed++;
        }
        return totals;
    }

    private async sweepBatch(provider: PagesDataProvider, store: ArtifactSnapshotStore, rows: MJArtifactRenditionEntity[],
        now: Date, totals: SweepTotals): Promise<void> {
        for (const row of rows) {
            try {
                const signed = this.signer.Read(row);
                if (!signed) {
                    await store.WithdrawRow(row);
                    totals.Withdrawn++;
                    continue;
                }
                const payload = signed.Payload;
                const outcome = await RunWithPageLock(payload.Approval.PageID, () => this.sweepOne(provider, store, row, payload, now));
                if (outcome) totals[outcome]++;
            } catch { totals.Failed++; }
        }
    }

    private async sweepOne(provider: PagesDataProvider, store: ArtifactSnapshotStore, row: MJArtifactRenditionEntity,
        payload: SnapshotPayload, now: Date): Promise<keyof SweepTotals | null> {
        const a = payload.Approval;
        let updated: SnapshotPayload;
        try {
            const user = await ResolveSnapshotPublisher(provider, a.PublisherUserID);
            RequirePageAccess(provider, user);
            const data = new PagesDataAccess(provider, user);
            const version = await this.publishedVersion(data, a);
            if (!version) return null;
            const registry = await data.BuildHydratedBlockRegistry(undefined, { IncludeDeprecated: true, RequireFresh: true });
            const parsed = ParseAndSanitizePageSpec(version.SpecJSON, { Registry: registry });
            if (!parsed.Spec || !parsed.Validation.Valid) throw new Error('Cannot verify page specification.');
            const embed = PageEmbeds(parsed.Spec).find(item => item.BlockID === a.BlockID);
            if (!embed || !MatchesPageEmbed(payload, embed, a.PageID, version.ID, parsed.Spec)) throw new SnapshotDenial('Page changed.');
            updated = await this.reauthorize(provider, user, version, embed, payload, now);
            if (!await this.publishedVersion(data, a, version)) return null;
        } catch (error) {
            // No new authorization on an incomplete check. The signed freshness deadline still applies.
            if (!(error instanceof SnapshotDenial)) throw error;
            return await store.WithdrawSnapshot(a.PageVersionID, a.BlockID, row.InputDigest) ? 'Withdrawn' : null;
        }
        await store.Save(this.signer.Sign(updated), row.InputDigest);
        return updated.ReapprovalRequired ? 'ReapprovalRequired' : updated.CapturedAt !== payload.CapturedAt ? 'Refreshed' : 'Authorized';
    }

    /** Pauses and pre-publication drafts are inert. Check again before persisting a refresh. */
    private async publishedVersion(data: PagesDataAccess, approval: SnapshotPayload['Approval'],
        previous?: MJPageVersionEntity): Promise<MJPageVersionEntity | null> {
        const [page, version] = await Promise.all([data.LoadPage(approval.PageID), data.LoadVersion(approval.PageVersionID)]);
        if (page?.Status === 'Paused') return null;
        if (!page || page.Status === 'Archived' || !version || !UUIDsEqual(version.PageID, page.ID)) {
            throw new SnapshotDenial('Page unavailable.');
        }
        const current = UUIDsEqual(page.CurrentPublishedVersionID, version.ID);
        if (!previous && !current && version.Status === 'Draft' && !version.PublishedAt) return null;
        if (page.Status !== 'Published' || !current || version.Status !== 'Published' ||
            (previous && previous.SpecJSON !== version.SpecJSON)) throw new SnapshotDenial('Superseded.');
        return version;
    }

    private async reauthorize(provider: PagesDataProvider, user: UserInfo, version: MJPageVersionEntity, embed: PageEmbed,
        previous: SnapshotPayload, now: Date): Promise<SnapshotPayload> {
        const pins = [previous.Approval.Artifact, ...previous.Approval.NestedArtifacts];
        const check = await this.project(provider, user, version.ID, embed, false, pins);
        if (check.PolicyDigest !== previous.Approval.PolicyDigest || previous.Approval.Sources.some((source, index) =>
            source.ApprovedColumns.some(field => !check.Sources[index]?.ApprovedColumns.includes(field)))) throw new SnapshotDenial('Approval revoked.');
        const renewed = { ...previous, ...authorization(now) };
        // The last approved model remains a public audience for the restricted-rendition guard.
        if (previous.ReapprovalRequired || previous.SourceFingerprint !== check.SourceFingerprint) return { ...renewed, ReapprovalRequired: true };
        if (embed.Props.SnapshotPolicy?.Mode !== 'Scheduled' || !previous.NextRefreshAt || Date.parse(previous.NextRefreshAt) > now.getTime()) return renewed;
        const output = await this.project(provider, user, version.ID, embed, true, pins);
        await this.assertStable(provider, user, version.ID, embed, output);
        if (output.PolicyDigest !== check.PolicyDigest || output.SourceFingerprint !== check.SourceFingerprint) throw new Error('Source changed during refresh.');
        return this.payload(version, embed, previous.Approval.SpecDigest, user, output, now, previous.NextRefreshAt);
    }
}

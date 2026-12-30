import { randomUUID } from 'node:crypto';
import { v5 as uuidV5 } from 'uuid';
import { RunActionParams } from '@memberjunction/actions-base';
import { BaseRemotableOperation, RemoteOperationError, RunInEntityTransaction, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CapturePageArtifactSnapshotsOperation, PublishArtifactToPageOperation, PAGES_CAPTURE_ARTIFACT_SNAPSHOTS_KEY, PAGES_PUBLISH_ARTIFACT_KEY,
    type CapturePageArtifactSnapshotsInput, type CapturePageArtifactSnapshotsOutput, type PublishArtifactToPageInput, type PublishArtifactToPageOutput,
    type MJPageDomainEntity, type MJPageEntity, type MJPageVersionEntity } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsValidPageSlug, ParseAndSanitizePageSpec, SanitizeArtifactEmbedProps, type IPageSpec, type PageJsonObject } from '@memberjunction/public-pages-core';
import { ApiRoute } from '../apiRoot.js';
import { configInfo } from '../config.js';
import { ArtifactSnapshotService } from '../artifactHosting/ArtifactSnapshotService.js';
import { ArtifactSnapshotSigner, SnapshotDigest } from '../artifactHosting/ArtifactSnapshotSigner.js';
import { LoadPinnedArtifact } from '../artifactHosting/ArtifactProjectionRegistry.js';
import { AssertPublishingIdentity, AuthorizeArtifacts, RequirePageAccess, ResolveSnapshotPublisher } from '../artifactHosting/SnapshotPublisherResolver.js';
import { PagesDataAccess, type PagesDataProvider } from '../pages/pagesData.js';
import { IsPagesDataProvider, RunWithPageLock, SaveOrThrow } from '../pages/actions/BasePagesAction.js';
import { PublishPageAction } from '../pages/actions/PublishPageAction.js';

// Scope retries to a publisher without using a database-generated GUID as the UUID namespace.
const PUBLISH_REQUEST_NAMESPACE = '3ef468e8-7896-4817-88d7-c3d48787795e';

async function validatedSpec(data: PagesDataAccess, json: string): Promise<IPageSpec> {
    const registry = await data.BuildHydratedBlockRegistry(undefined, { IncludeDeprecated: true });
    const parsed = ParseAndSanitizePageSpec(json, { Registry: registry });
    if (!parsed.Spec || !parsed.Validation.Valid) throw new RemoteOperationError('INVALID_INPUT', 'Invalid page specification.');
    return parsed.Spec;
}

@RegisterClass(BaseRemotableOperation, PAGES_CAPTURE_ARTIFACT_SNAPSHOTS_KEY)
export class CapturePageArtifactSnapshotsServerOperation extends CapturePageArtifactSnapshotsOperation {
    public override get DisallowMagicLinkScope(): boolean { return true; }
    public override GetScopeResourceIds(input: CapturePageArtifactSnapshotsInput): string[] { return [input?.PageID, input?.PageVersionID]; }

    protected override async Authorize(input: CapturePageArtifactSnapshotsInput, user: UserInfo): Promise<boolean> {
        AssertPublishingIdentity(user, user.ID);
        return IsValidUUID(input?.PageID) && IsValidUUID(input?.PageVersionID) && /^[a-f0-9]{64}$/.test(input.ExpectedSpecDigest);
    }

    protected override async InternalExecute(input: CapturePageArtifactSnapshotsInput, provider: IMetadataProvider, user: UserInfo): Promise<CapturePageArtifactSnapshotsOutput> {
        if (!IsPagesDataProvider(provider)) throw new RemoteOperationError('ACCESS_DENIED', 'Missing page provider.');
        return RunWithPageLock(input.PageID, async () => {
            const data = new PagesDataAccess(provider, user);
            RequirePageAccess(provider, user);
            const [page, version] = await Promise.all([data.LoadPage(input.PageID), data.LoadVersion(input.PageVersionID)]);
            if (!page || !version || version.Status !== 'Draft' || !UUIDsEqual(version.PageID, page.ID)) throw new RemoteOperationError('NOT_FOUND', 'Draft unavailable.');
            const spec = await validatedSpec(data, version.SpecJSON);
            const ids = await new ArtifactSnapshotService().CapturePageVersionSnapshots(provider, version, spec, user, { ExpectedSpecDigest: input.ExpectedSpecDigest });
            return { Success: true, PageID: page.ID, PageVersionID: version.ID, SpecDigest: SnapshotDigest(spec), CapturedBlockIDs: ids };
        });
    }
}

function blockProps(input: PublishArtifactToPageInput) {
    const raw: PageJsonObject = { ArtifactID: input.ArtifactID, VersionID: input.VersionID, Audience: input.Audience };
    if (input.RenditionID !== undefined) raw.RenditionID = input.RenditionID;
    if (input.SnapshotPolicy !== undefined) raw.SnapshotPolicy = input.SnapshotPolicy;
    if (input.ApprovedColumns !== undefined) raw.ApprovedColumns = input.ApprovedColumns;
    if (input.EmbedChrome !== undefined) raw.EmbedChrome = input.EmbedChrome;
    if (input.MediaPlayback !== undefined) raw.MediaPlayback = { ...input.MediaPlayback };
    const props = SanitizeArtifactEmbedProps(raw);
    if (!props) throw new RemoteOperationError('INVALID_INPUT', 'Invalid artifact presentation.');
    return props;
}

@RegisterClass(BaseRemotableOperation, PAGES_PUBLISH_ARTIFACT_KEY)
export class PublishArtifactToPageServerOperation extends PublishArtifactToPageOperation {
    public override get DisallowMagicLinkScope(): boolean { return true; }
    public override GetScopeResourceIds(input: PublishArtifactToPageInput): string[] {
        return input?.Destination?.Kind === 'Existing' ? [input.ArtifactID, input.Destination.PageID] : [input?.ArtifactID];
    }

    protected override async Authorize(input: PublishArtifactToPageInput, user: UserInfo): Promise<boolean> {
        AssertPublishingIdentity(user, user.ID);
        const dest = input?.Destination;
        if (input.RequestID !== undefined && !IsValidUUID(input.RequestID)) return false;
        if (!dest || (input.PublishImmediately !== undefined && typeof input.PublishImmediately !== 'boolean')) return false;
        blockProps(input);
        return dest.Kind === 'Existing' ? IsValidUUID(dest.PageID) : dest.Kind === 'New' && !!dest.Name?.trim() &&
            IsValidPageSlug(dest.Slug) && (!dest.PageDomainID || IsValidUUID(dest.PageDomainID));
    }

    protected override async InternalExecute(input: PublishArtifactToPageInput, provider: IMetadataProvider, caller: UserInfo): Promise<PublishArtifactToPageOutput> {
        if (!IsPagesDataProvider(provider)) throw new RemoteOperationError('ACCESS_DENIED', 'Missing page provider.');
        new ArtifactSnapshotSigner().RequireConfigured();
        const user = await ResolveSnapshotPublisher(provider, caller.ID);
        const isNew = input.Destination.Kind === 'New';
        RequirePageAccess(provider, user, isNew, isNew);
        await AuthorizeArtifacts(provider, [input.ArtifactID], user, input.Audience !== 'Authenticated');
        const source = await LoadPinnedArtifact(provider, user, input.ArtifactID, input.VersionID);
        // A lost response or a failed capture can leave a committed draft. Scope retry identity to
        // the publishing user and pinned source, and recheck all authorizations on every invocation.
        const blockID = 'artifact-' + (input.RequestID
            ? uuidV5([user.ID, input.RequestID, input.ArtifactID, input.VersionID].map(NormalizeUUID).join('/'), PUBLISH_REQUEST_NAMESPACE)
            : randomUUID());
        const data = new PagesDataAccess(provider, user);
        const dest = input.Destination;
        const lockKey = dest.Kind === 'Existing' ? dest.PageID : `new/${dest.PageDomainID ?? ''}/${dest.Slug}`;
        const { page, version, sanitized } = await RunWithPageLock(lockKey, () =>
            RunInEntityTransaction(provider, () => this.saveOccurrence(data, input, blockID)));
        if (version.Status === 'Draft') {
            if (input.PublishImmediately === true) await this.publish(provider, user, version);
            else await new ArtifactSnapshotService().CapturePageVersionSnapshots(provider, version, sanitized, user);
        }
        const base = configInfo.magicLink?.explorerUrl?.replace(/\/+$/, '');
        return { Success: true, PageID: page.ID, PageVersionID: version.ID, BlockID: blockID,
            PublicURL: await this.pageUrl(data, page),
            AuthenticatedURL: base ? base + '/resource/artifact/' + input.ArtifactID + '?version=' + source.Version.VersionNumber : undefined };
    }

    private async saveOccurrence(data: PagesDataAccess, input: PublishArtifactToPageInput, blockID: string) {
        const dest = input.Destination;
        const collision = dest.Kind === 'New' ? await data.FindPageBySlug(dest.Slug, dest.PageDomainID ?? null) : null;
        const page = collision ?? await this.destination(data, dest);
        if (page.Status === 'Archived') throw new Error('Page unavailable.');
        const versions = await data.ListVersions(page.ID);
        const props = blockProps(input);
        if (input.RequestID) {
            for (const version of versions) {
                if (!version.SpecJSON.includes(blockID)) continue;
                const spec = await validatedSpec(data, version.SpecJSON);
                const block = spec.Blocks.find(item => item.ID === blockID && item.Type === 'artifact-embed');
                if (!block) continue;
                if (version.Status === 'Draft') {
                    block.Props = props;
                    return this.saveDraft(data, page, version, spec);
                }
                if (version.Status === 'Published' && page.Status === 'Published' && UUIDsEqual(page.CurrentPublishedVersionID, version.ID)
                    && SnapshotDigest(block.Props) === SnapshotDigest(props)) return { page, version, sanitized: spec };
                throw new Error('The previous publication changed. Review the Page before publishing again.');
            }
        }
        if (collision) throw new Error('Page slug is in use.');
        const version = await this.draft(data, page, versions);
        const spec = await validatedSpec(data, version.SpecJSON);
        spec.Blocks.push({ Type: 'artifact-embed', ID: blockID, Props: props });
        return this.saveDraft(data, page, version, spec);
    }

    private async saveDraft(data: PagesDataAccess, page: MJPageEntity, version: MJPageVersionEntity, spec: IPageSpec) {
        const sanitized = await validatedSpec(data, JSON.stringify(spec));
        version.SpecJSON = JSON.stringify(sanitized);
        await SaveOrThrow(version, 'MJ: Page Versions');
        return { page, version, sanitized };
    }

    private async pageUrl(data: PagesDataAccess, page: MJPageEntity): Promise<string> {
        const parts = [page.Slug];
        let parent = page.ParentPageID;
        const visited = new Set<string>();
        while (parent) {
            const item = await data.LoadPage(parent);
            if (!item || visited.has(item.Slug)) throw new Error('Invalid page hierarchy.');
            visited.add(item.Slug);
            parts.unshift(item.Slug);
            parent = item.ParentPageID;
        }
        if (page.PageDomainID) {
            const domain = await data.Provider.GetEntityObject<MJPageDomainEntity>('MJ: Page Domains', data.ContextUser);
            if (!await domain.Load(page.PageDomainID)) throw new Error('Domain unavailable.');
            return 'https://' + domain.Hostname + '/' + parts.join('/');
        }
        return ApiRoute('/pages/' + parts.join('/'), { absolute: true });
    }

    private async destination(data: PagesDataAccess, dest: PublishArtifactToPageInput['Destination']): Promise<MJPageEntity> {
        if (dest.Kind === 'Existing') {
            const page = await data.LoadPage(dest.PageID);
            if (!page || page.Status === 'Archived') throw new RemoteOperationError('NOT_FOUND', 'Page unavailable.');
            return page;
        }
        if (dest.PageDomainID) {
            const domain = await data.Provider.GetEntityObject<MJPageDomainEntity>('MJ: Page Domains', data.ContextUser);
            if (!await domain.Load(dest.PageDomainID)) throw new Error('Domain unavailable.');
        }
        const page = await data.Provider.GetEntityObject<MJPageEntity>('MJ: Pages', data.ContextUser);
        page.NewRecord();
        page.Name = dest.Name.trim();
        page.Slug = dest.Slug;
        page.PageDomainID = dest.PageDomainID ?? null;
        page.PageKind = 'Content';
        page.PageGoal = 'CTA Click';
        page.RobotsPolicy = 'Index, Follow';
        page.Status = 'Draft';
        page.Configuration = JSON.stringify({ ConsentMode: 'functional_only' });
        await SaveOrThrow(page, 'MJ: Pages');
        return page;
    }

    private async draft(data: PagesDataAccess, page: MJPageEntity, versions: MJPageVersionEntity[]): Promise<MJPageVersionEntity> {
        const draft = versions.find(version => version.Status === 'Draft');
        if (draft) return draft;
        RequirePageAccess(data.Provider, data.ContextUser, false, true);
        const prior = versions.find(version => UUIDsEqual(version.ID, page.CurrentPublishedVersionID));
        if (page.CurrentPublishedVersionID && !prior) throw new Error('Page version unavailable.');
        const version = await data.Provider.GetEntityObject<MJPageVersionEntity>('MJ: Page Versions', data.ContextUser);
        version.NewRecord();
        version.PageID = page.ID;
        version.VersionNumber = (versions[0]?.VersionNumber ?? 0) + 1;
        version.Status = 'Draft';
        version.Title = prior?.Title ?? page.Name;
        version.MetaDescription = prior?.MetaDescription ?? null;
        version.OGImageFileID = prior?.OGImageFileID ?? null;
        version.Configuration = prior?.Configuration ?? null;
        version.SpecJSON = prior?.SpecJSON ?? JSON.stringify({ SchemaVersion: 1, Blocks: [] });
        return version;
    }

    private async publish(provider: PagesDataProvider, user: UserInfo, version: MJPageVersionEntity): Promise<void> {
        const params = new RunActionParams();
        params.ContextUser = user;
        params.Provider = provider;
        params.Params = [{ Name: 'PageVersionID', Value: version.ID, Type: 'Input' },
            { Name: 'ExpectedSpecDigest', Value: SnapshotDigest(version.SpecJSON), Type: 'Input' }];
        const result = await new PublishPageAction().Run(params);
        if (!result.Success) throw new RemoteOperationError('PUBLISH_FAILED', 'Page publication did not complete.');
    }
}

export function LoadPageArtifactHostingOperations(): void {
    void CapturePageArtifactSnapshotsServerOperation;
    void PublishArtifactToPageServerOperation;
}
